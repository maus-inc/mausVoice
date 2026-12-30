use serde::Serialize;
use std::cmp;
use std::sync::Arc;
use std::sync::PoisonError;
use std::time::Duration;

use crate::platform::Recorder;

/// Where a voice-triggered stop asked the recording to end, in capture-rate
/// sample units, together with the capture-stream generation it belongs to.
///
/// `None` means no boundary is pending, which is distinct from a boundary at
/// sample zero: a stop phrase that starts at the first retained sample is a
/// valid empty-prefix trim, not an absent one. The voice activation worker sets
/// it the moment it detects the stop phrase, before it emits the event that
/// makes the renderer stop, so the boundary is always in place when the
/// recording seals. It is cleared at the start of every recording so a value
/// can never leak into another take.
static PENDING_STOP_BOUNDARY: std::sync::Mutex<Option<(u64, u64)>> = std::sync::Mutex::new(None);

/// Serialises tests that read or clear the process-wide stop boundary, so a
/// recorder test that starts a take cannot clear the slot between a boundary
/// test's set and take.
#[cfg(test)]
pub(crate) static STOP_BOUNDARY_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Records where a voice-triggered stop wants the recording to end, in
/// capture-rate sample units, on the capture stream `generation`.
pub fn set_pending_stop_boundary(sample: u64, generation: u64) {
    *PENDING_STOP_BOUNDARY
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some((sample, generation));
}

/// Takes and clears the pending stop boundary, if one was set on `generation`. A
/// boundary from another stream is discarded rather than applied to this
/// recording's pre-roll.
fn take_pending_stop_boundary(generation: u64) -> Option<u64> {
    let pending = PENDING_STOP_BOUNDARY
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    match pending {
        Some((sample, boundary_generation)) if boundary_generation == generation => Some(sample),
        Some(_) => {
            log::warn!("dropping a stop boundary from a different capture stream");
            None
        }
        None => None,
    }
}

/// Clears any pending stop boundary, called when a recording starts.
fn clear_pending_stop_boundary() {
    *PENDING_STOP_BOUNDARY
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = None;
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InputDeviceDescriptor {
    pub label: String,
    pub is_default: bool,
    pub caution: bool,
    // Whether this looks like a Bluetooth headset.
    //
    // Deliberately a plain comment rather than a doc comment: specta exports
    // `///` on a field into `bindings.ts`, which would inline all of this into
    // the middle of a one-line TypeScript type. The full rationale lives in
    // `docs/decisions/warm-microphone-policy.md`.
    //
    // A separate flag from `caution`, because the two answer different
    // questions. `caution` is a *ranking* verdict -- this device will sound
    // worse than an alternative, so prefer another -- and the selector shows it
    // as "May provide lower audio quality". This one is a *cost* verdict about
    // the device the user has already picked: holding it open on behalf of
    // keep-ready moves the link to its hands-free profile, which degrades output
    // audio and drains the headset for as long as the hold lasts. A device can
    // be worth choosing and still carry that cost, which is why one flag could
    // not carry it.
    //
    // Still a name heuristic: cpal exposes no transport and CoreAudio/ALSA/
    // WASAPI each spell it differently. It is used only to add a sentence of
    // copy, never to change behaviour, so a false positive costs wording and a
    // false negative costs an unexplained battery drain.
    pub bluetooth: bool,
}

/// Name fragments that identify a Bluetooth headset.
///
/// Hoisted out of the cpal module so the PulseAudio lister can use the same list.
/// It could not before: the Linux path built every descriptor with
/// `caution: false`, so on the one platform where a Bluetooth headset is the
/// common case, the selector offered it as an ordinary device and nothing
/// downstream could tell the difference. Two copies of a keyword list is how the
/// two copies drift.
const LOW_QUALITY_INPUT_KEYWORDS: &[&str] = &[
    "airpods",
    "beats",
    "bluetooth",
    "earbud",
    "hands-free",
    "headset",
    "hfp",
    "hsp",
    "sony wh-",
];

/// Whether a device label names a Bluetooth headset.
///
/// A heuristic on purpose and by necessity: cpal exposes no transport, and
/// CoreAudio, ALSA and WASAPI each spell the same headset differently. Every
/// consumer uses it only to *describe* a device -- to rank it or to warn about
/// holding it open -- never to change what the app does, so a miss costs wording
/// rather than behaviour.
pub(crate) fn label_has_low_quality_keyword(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    LOW_QUALITY_INPUT_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
}

/// Creates the recorder and the pre-warm handle, backed by one manager.
///
/// They must be the same object. The whole point of holding a device open is
/// that the press adopts the stream that is already running, and adoption
/// happens inside the recorder's own start path: two managers would each hold
/// their own slot, the press would open a second stream, and the hold would have
/// bought nothing but a microphone indicator.
///
/// They are registered as two state types because they are two capabilities. A
/// command that starts a recording asks for the recorder; a command that holds a
/// device asks for the warm handle, and neither has to claim the other's
/// methods.
pub fn new_audio_backends() -> (Arc<dyn Recorder>, Arc<dyn crate::platform::WarmCapture>) {
    let manager = Arc::new(cpal_impl::RecordingManager::new());
    ((manager.clone() as Arc<dyn Recorder>), manager)
}

/// Every input device across all hosts, deduplicated by label, with default
/// and caution flags.
pub fn list_input_devices() -> Vec<InputDeviceDescriptor> {
    cpal_impl::list_input_devices()
}

// ── Level metering, shared by every backend ─────────────────────────────

/// Bins in the level meter. Fixed so the webview's meter renders the same
/// number of bars whichever backend produced the samples.
pub(crate) const LEVEL_BIN_COUNT: usize = 12;

/// How often level bins reach the webview. The callbacks arrive at buffer
/// rate, far faster than a meter can be read.
pub(crate) const LEVEL_DISPATCH_INTERVAL: Duration = Duration::from_millis(48);

/// How often buffered audio reaches the webview, as audio rather than levels.
pub(crate) const CHUNK_DISPATCH_INTERVAL: Duration = Duration::from_millis(100);

/// Fold samples into [`LEVEL_BIN_COUNT`] mean-absolute-amplitude bins.
///
/// Every backend meters the same way, so the meter means the same thing on
/// every platform; only the sample delivery differs.
pub(crate) fn compute_level_bins(samples: &[f32]) -> Vec<f32> {
    if samples.is_empty() {
        return vec![0.0; LEVEL_BIN_COUNT];
    }

    let frames_per_bin = cmp::max(1, samples.len() / LEVEL_BIN_COUNT);
    let mut bins = vec![0.0f32; LEVEL_BIN_COUNT];
    let mut counts = vec![0u32; LEVEL_BIN_COUNT];

    for (index, sample) in samples.iter().enumerate() {
        let bin_index = cmp::min(index / frames_per_bin, LEVEL_BIN_COUNT - 1);
        bins[bin_index] += sample.abs();
        counts[bin_index] += 1;
    }

    for (value, count) in bins.iter_mut().zip(counts) {
        if count > 0 {
            *value = (*value / count as f32).clamp(0.0, 1.0);
        }
    }

    bins
}

/// Keep only the valid prefix when an input device produces non-finite samples.
pub(crate) fn retain_finite_prefix(samples: &mut Vec<f32>) -> bool {
    if let Some(index) = samples.iter().position(|sample| !sample.is_finite()) {
        samples.truncate(index);
        false
    } else {
        true
    }
}

// ── CPAL backend ────────────────────────────────────────────────────────

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/src/host/alsa/stream_buffer.rs"]
mod cpal_alsa_stream_buffer;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/src/host/alsa/output_pending.rs"]
mod cpal_alsa_output_pending;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/src/host/alsa/input_start.rs"]
mod cpal_alsa_input_start;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/src/host/alsa/input_probe.rs"]
mod cpal_alsa_input_probe;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/src/audio_unit/input_buffer.rs"]
mod coreaudio_input_buffer;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_listener_adapter.rs"]
mod coreaudio_macos_listener_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_devices_adapter.rs"]
mod coreaudio_macos_devices_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_sample_rate_adapter.rs"]
mod coreaudio_macos_sample_rate_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_physical_format_adapter.rs"]
mod coreaudio_macos_physical_format_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_device_scope_adapter.rs"]
mod coreaudio_macos_device_scope_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_hog_adapter.rs"]
mod coreaudio_macos_hog_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/macos_device_name_adapter.rs"]
mod coreaudio_macos_device_name_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/property_output_adapter.rs"]
mod coreaudio_property_output_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/action_flags_handle_adapter.rs"]
mod coreaudio_action_flags_handle_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/callback_data_adapter.rs"]
mod coreaudio_callback_data_adapter;

#[cfg(test)]
#[path = "../../../../../patches/coreaudio-rs-0.11.3/tests/stream_format_adapter.rs"]
mod coreaudio_stream_format_adapter;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/tests/wasapi_thread_priority_adapter.rs"]
mod cpal_wasapi_thread_priority_adapter;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/tests/coreaudio_stream_format_adapter.rs"]
mod cpal_coreaudio_stream_format_adapter;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/tests/macos_input_lifetime.rs"]
mod cpal_macos_input_lifetime;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/tests/macos_listener_lifetime.rs"]
mod cpal_macos_listener_lifetime;

#[cfg(test)]
#[path = "../../../../../patches/cpal-0.15.3/tests/macos_property_data.rs"]
mod cpal_macos_property_data;

mod cpal_impl {
    use super::{
        compute_level_bins, InputDeviceDescriptor, CHUNK_DISPATCH_INTERVAL, LEVEL_DISPATCH_INTERVAL,
    };
    use crate::domain::{RecordedAudio, RecordingMetrics, RecordingResult};
    use crate::errors::RecordingError;
    use crate::platform::audio_stage::{
        AudioStartupStage, AudioStartupSummary, AudioStartupTrace, FirstPcmSignal,
    };
    use crate::platform::{ChunkCallback, LevelCallback, Recorder};
    use crate::voice_activation::boundary::KEEP_ALL;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{Device, HostId, SampleFormat, Stream, StreamConfig};
    use std::cmp;
    use std::collections::{HashMap, VecDeque};
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
    use std::time::{Duration, Instant};

    #[derive(Clone)]
    struct CachedDeviceInfo {
        host_id: HostId,
        confirmed: bool,
        preference: Option<String>,
        /// Disambiguated label, so the cache re-resolves the exact same device
        /// even when the host exposes several inputs under one name.
        device_label: String,
    }

    /// A fixed-size ring of recent samples kept while no recording is running.
    ///
    /// Its capacity is a sample count, not a duration: it is sized from the rate
    /// of the device it is collecting from, so the same two-second setting means
    /// two seconds at 44.1 kHz and at 48 kHz.
    struct Preroll {
        samples: VecDeque<f32>,
        cap: usize,
        /// Every sample ever pushed, including ones the cap dropped. A caller
        /// records this at a handoff so it can remove only the audio from
        /// before that point and keep the PCM captured after it.
        total: u64,
    }

    impl Preroll {
        fn new(cap: usize) -> Self {
            Self {
                samples: VecDeque::with_capacity(cap),
                cap,
                total: 0,
            }
        }

        /// Adds samples, discarding the oldest once the ring is full.
        ///
        /// A zero-capacity ring keeps nothing, which is what a cold start and a
        /// zero second pre-roll both ask for.
        ///
        /// Whole blocks are kept or dropped, never split. A block is one device
        /// callback, so its samples are contiguous in time; trimming a few
        /// samples off its head to fit the cap would keep a fragment of speech
        /// that begins mid-syllable and, worse, would make the kept audio start
        /// at an arbitrary offset rather than at a block boundary. Dropping the
        /// whole block instead loses at most one buffer of context, and the cap
        /// is rounded up so it rarely comes to that.
        fn push(&mut self, samples: &[f32]) {
            if samples.is_empty() {
                return;
            }
            self.total = self.total.saturating_add(samples.len() as u64);
            if self.cap == 0 {
                return;
            }
            if samples.len() >= self.cap {
                // A single block larger than the whole ring: keep its tail,
                // because the end of the block is the audio closest to the press.
                self.samples.clear();
                self.samples
                    .extend(samples[samples.len() - self.cap..].iter().copied());
                return;
            }
            if self.samples.len() + samples.len() > self.cap {
                // Make room for the whole block by dropping old blocks from the
                // head. Whatever the head holds is what must give way: trimming
                // the incoming block instead keeps a piece of audio that begins
                // mid-block and, with a long enough block, a fragment of the
                // speech the ring exists to preserve.
                let excess = self.samples.len() + samples.len() - self.cap;
                let drop_whole = excess.min(self.samples.len());
                self.samples.drain(..drop_whole);
            }
            self.samples.extend(samples.iter().copied());
        }

        /// Takes everything in the ring, oldest first.
        fn drain(&mut self) -> Vec<f32> {
            self.samples.drain(..).collect()
        }

        fn resize(&mut self, capacity: usize) {
            self.cap = capacity;
            let excess = self.len().saturating_sub(capacity);
            self.samples.drain(..excess);
        }

        fn clear(&mut self) {
            self.samples.clear();
        }

        /// Drops every sample pushed before `keep_from`, keeping the audio that
        /// arrived after the mark. A voice-stop handoff uses this to remove the
        /// retired take's stop phrase without discarding PCM the warm stream
        /// has already captured for the next press.
        fn clear_before(&mut self, keep_from: u64) {
            let held_start = self.total.saturating_sub(self.samples.len() as u64);
            let drop_count = keep_from
                .saturating_sub(held_start)
                .min(self.samples.len() as u64) as usize;
            self.samples.drain(..drop_count);
        }

        fn total(&self) -> u64 {
            self.total
        }

        fn len(&self) -> usize {
            self.samples.len()
        }
    }

    /// The sample count a pre-roll of this length holds at this rate.
    ///
    /// Rounded up, and the direction is deliberate. The ring is filled one
    /// device buffer at a time and each block is kept whole, so a capacity that
    /// is a fraction of a buffer short loses a full block, which on a 1024-frame
    /// device is 21 ms of the speech the user asked to keep. Rounding up costs at
    /// most a fraction of a millisecond more than requested and never drops a
    /// block that fits.
    fn preroll_capacity(preroll: Duration, sample_rate: u32) -> usize {
        if sample_rate == 0 {
            return 0;
        }
        let samples = (preroll.as_secs_f64() * f64::from(sample_rate)).ceil();
        if !samples.is_finite() || samples <= 0.0 {
            return 0;
        }
        samples.min(u32::MAX as f64) as usize
    }

    /// The warm ring keeps the audio that arrives while the worker waits for the
    /// sidecar, so a wake handoff can append it without a hole. The sidecar
    /// accepts a segment of up to 30 s and the worker is blocked for that
    /// request, so a ring sized only to the user's pre-roll would overwrite the
    /// audio between the wake seed and the live head. The extra samples are
    /// bounded, and a manual press trims the ring back to the configured
    /// pre-roll.
    const WARM_HANDOFF_SECONDS: f32 =
        crate::voice_activation::SIDECAR_HARD_MAX_SEGMENT_SECONDS + 4.0;

    fn warm_ring_capacity(preroll: Duration, sample_rate: u32) -> usize {
        let requested = preroll_capacity(preroll, sample_rate);
        let handoff = preroll_capacity(Duration::from_secs_f32(WARM_HANDOFF_SECONDS), sample_rate);
        requested.max(handoff)
    }

    /// The ring a stopping recording should leave its own samples in, if any.
    ///
    /// `None` returns the stream to discarding, which is what a stop with no
    /// hold configured does. The stream is still closed by the caller; this only
    /// decides whether it stays open at all.
    fn warm_ring(ring: &Arc<Mutex<Preroll>>, hold_after_stop: bool) -> Option<Arc<Mutex<Preroll>>> {
        if hold_after_stop {
            Some(Arc::clone(ring))
        } else {
            None
        }
    }

    /// Where a recording's audio should go once it stops.
    ///
    /// Holding and the pre-roll are separate decisions that always travel
    /// together, and both need the shared ring, so they are passed as one value
    /// rather than as three arguments every call site has to keep in step.
    #[derive(Clone, Copy)]
    struct HoldPlan<'a> {
        /// Whether the stream should stay open after this recording stops.
        hold_after_stop: bool,
        /// How much audio from before the press to keep.
        preroll: Duration,
        /// The ring a held stream collects into, sized by the start itself from
        /// the device's own rate.
        ring: &'a Arc<Mutex<Preroll>>,
        manager: &'a LocalRecordingManager,
        /// Wake boundary in capture-rate samples, applied to a cold start that
        /// carries the wake seed.
        keep_from_sample: Option<u64>,
    }

    fn pause_stream_with_retry<E: std::fmt::Display>(
        mut pause: impl FnMut() -> Result<(), E>,
    ) -> bool {
        match pause() {
            Ok(()) => true,
            Err(error) => {
                log::error!("failed to pause input stream: {error}");
                match pause() {
                    Ok(()) => true,
                    Err(error) => {
                        log::error!("failed to retry pausing input stream: {error}");
                        false
                    }
                }
            }
        }
    }

    // Linux ALSA uses a kernel-managed mmap ring buffer and PCM device handle
    // where an in-flight worker failure or unclean teardown can lose hardware
    // release guarantees. Only our patched ALSA backend exposes this process-wide
    // uncertainty latch (`alsa_capture_cleanup_uncertain`), which permanently marks
    // capture release as unconfirmed until restart.
    //
    // Other platform backends (CoreAudio on macOS, WASAPI on Windows) provide
    // synchronous device teardown semantics through their OS audio graphs, so
    // driver handles are reliably released upon stream drop without leaving
    // process-global uncertainty latches.
    fn capture_cleanup_uncertain() -> bool {
        #[cfg(target_os = "linux")]
        {
            cpal::alsa_capture_cleanup_uncertain()
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    }

    fn release_stream(stream: &mut Stream) -> (bool, bool) {
        #[cfg(target_os = "linux")]
        {
            #[allow(unreachable_patterns)]
            return match stream.as_inner_mut() {
                cpal::platform::StreamInner::Alsa(stream) => {
                    let released = pause_stream_with_retry(|| stream.stop_input_for_release());
                    (released, released && stream.capture_worker_failed())
                }
                _ => (false, true),
            };
        }
        #[cfg(target_os = "macos")]
        {
            let cpal::platform::StreamInner::CoreAudio(input) = stream.as_inner();
            if let Err(error) = input.quiesce_input() {
                log::error!("failed to retire input callbacks: {error}");
                return (false, true);
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            if !pause_stream_with_retry(|| stream.pause()) {
                return (false, true);
            }
            #[cfg(target_os = "macos")]
            {
                let cpal::platform::StreamInner::CoreAudio(input) = stream.as_inner();
                if let Err(error) = input.close_paused_input() {
                    log::error!("failed to close input stream: {error}");
                    return (false, true);
                }
            }
            (true, false)
        }
    }

    /// What the capture callback does with a block of audio.
    ///
    /// Swapping this instead of building a stream per recording is the whole
    /// design: the device is opened once and stays open, and a press only
    /// changes who receives the samples.
    enum SinkMode {
        /// Captured samples are dropped. Only reachable while a stream is being
        /// retired, and never with a user-visible consequence.
        Discard,
        /// Nothing is recording; keep a bounded tail for the next start.
        Warm { preroll: Arc<Mutex<Preroll>> },
        /// A recording is running and owns everything captured.
        Recording {
            buffer: Arc<Mutex<Vec<f32>>>,
            level: Option<Arc<LevelEmitter>>,
            chunk: Option<Arc<ChunkEmitter>>,
            /// The ring that becomes the next press's pre-roll if this stream
            /// stays open when the recording stops.
            ///
            /// Filled alongside the buffer, and the reason is a defect this
            /// replaced: the ring was only ever filled while nothing was
            /// recording, so the first warm press after a cold start inherited an
            /// empty ring. The setting made no difference in exactly the case it
            /// is most often used in -- someone dictates, keeps dictating, and
            /// never turns on keep-ready.
            preroll: Option<Arc<Mutex<Preroll>>>,
        },
    }

    /// The capture callback's destination, shared between the audio thread and
    /// whichever command currently owns the stream.
    struct StreamSink {
        state: Mutex<SinkMode>,
        /// The first block after the stream started: the device-open cost.
        first_pcm: Arc<FirstPcmSignal>,
        /// The first block after a recording subscribed: the press latency.
        first_recorded: FirstPcmSignal,
        /// The offset `first_recorded` fired at, kept so a start can read it
        /// back on its own clock rather than by scraping the log.
        recorded_at_us: AtomicU64,
        /// Callback or resume timestamp on the sink's lifetime clock (`born`).
        /// A new press resets latency measurements, not the silence window.
        last_activity_us: AtomicU64,
        /// True while the stream is deliberately paused. A paused device
        /// delivers nothing and must not read as a dead one.
        paused: AtomicBool,
        /// True after a stop that does not keep the stream warm.
        stopped: AtomicBool,
        /// Whether any block has ever arrived.
        ///
        /// A device that opens and then never calls back delivers nothing, and
        /// that is indistinguishable from a healthy one until either a block or
        /// enough time passes. `last_activity_us` cannot express it: its zero value
        /// is the "nothing yet" sentinel.
        delivered: AtomicBool,
        /// Set when the host reported an error that ends the stream, with the
        /// fault's token. A stream that has died keeps looking healthy from the
        /// outside — it exists, it is in the warm slot, nothing errors again —
        /// so the death has to be recorded where the stop path can read it.
        ///
        /// Transient faults are not recorded: they are the ones the host
        /// recovers from, and retiring on them is the rebuild loop.
        faulted: Mutex<Option<&'static str>>,
        /// How many errors the host has reported on this stream.
        ///
        /// Only used to keep a storm from filling the log: cpal's ALSA worker
        /// keeps polling a device in `POLLERR` and calls the error callback on
        /// every iteration, so an unthrottled `log::error!` per error is tens of
        /// thousands of lines a second for a stream that is already lost.
        faults_reported: AtomicU64,
        /// How many times the fault token has been read, for the test above.
        fault_reads: AtomicUsize,
        /// When the first fatal fault was recorded, in microseconds since
        /// `born`; zero until one arrives.
        ///
        /// The host reports errors on a thread of its own, and on Windows that
        /// callback can run after the stop has already read the token. Without a
        /// timestamp the stop path cannot tell a fault that belongs to this
        /// recording from one that predates it, so it cannot tell how long to
        /// wait for a late one.
        fault_at_us: AtomicU64,
        origin: Mutex<Instant>,
        /// When this sink was built, on a clock nothing resets.
        ///
        /// `origin` is deliberately restarted on a resume and on a new
        /// recording, because it measures "how long after the press"; the pause
        /// bookkeeping needs a clock that only ever moves forward, or the total
        /// paused time would be measured against a moving zero.
        born: Instant,
        /// Total time this stream has spent deliberately paused, in
        /// microseconds, closed intervals only.
        paused_total_us: AtomicU64,
        /// When the current pause began, in microseconds since `born`; zero when
        /// the stream is not paused.
        paused_at_us: AtomicU64,
        /// Optional native consumer of every delivered block. Called on the
        /// audio thread, so it must only enqueue.
        tap: Mutex<Option<crate::platform::AudioTap>>,
        /// The rate this stream's device delivers at. Passed to the tap with
        /// every block so a consumer survives the device reopening at a new rate.
        sample_rate: AtomicU32,
        /// Absolute index the next delivered sample will receive on this
        /// stream's timeline.
        delivered_samples: AtomicU64,
        /// Absolute index, on this stream's timeline, of the first sample of the
        /// recording buffer, captured at `start_recording`. The buffer starts
        /// with the pre-roll, so this is the delivered count minus the seed
        /// length. The stop trim subtracts it to map an absolute phrase boundary
        /// onto a buffer index.
        recording_origin: AtomicU64,
        /// The stream position where the recording's first live sample was
        /// delivered, captured at `start_recording` under the state lock. A cold
        /// start discards blocks before the recording subscribes, and those
        /// advance `delivered_samples`, so a stop boundary from the tap counts
        /// them. The cold-seed rebase subtracts this before adding the seed
        /// length.
        recording_subscribed_at: AtomicU64,
        /// Bumped each time the manager builds a sink, so a consumer can tell a
        /// rebuilt device apart from a continuous stream even when the rate and
        /// offset look unchanged.
        generation: AtomicU64,
    }

    impl StreamSink {
        fn new(mode: SinkMode) -> Arc<Self> {
            Arc::new(Self {
                state: Mutex::new(mode),
                first_pcm: Arc::new(FirstPcmSignal::default()),
                first_recorded: FirstPcmSignal::default(),
                recorded_at_us: AtomicU64::new(0),
                last_activity_us: AtomicU64::new(0),
                delivered: AtomicBool::new(false),
                paused: AtomicBool::new(false),
                stopped: AtomicBool::new(false),
                faulted: Mutex::new(None),
                faults_reported: AtomicU64::new(0),
                fault_reads: AtomicUsize::new(0),
                fault_at_us: AtomicU64::new(0),
                origin: Mutex::new(Instant::now()),
                born: Instant::now(),
                paused_total_us: AtomicU64::new(0),
                paused_at_us: AtomicU64::new(0),
                tap: Mutex::new(None),
                sample_rate: AtomicU32::new(0),
                delivered_samples: AtomicU64::new(0),
                recording_origin: AtomicU64::new(0),
                recording_subscribed_at: AtomicU64::new(0),
                generation: AtomicU64::new(0),
            })
        }

        /// The recording's buffer, when a recording is subscribed.
        ///
        /// Test-only: production reads the buffer it was handed by
        /// `start_recording` rather than reaching back through the sink.
        #[cfg(test)]
        fn lock_recording_buffer(&self) -> Option<Arc<Mutex<Vec<f32>>>> {
            match &*self.lock() {
                SinkMode::Recording { buffer, .. } => Some(Arc::clone(buffer)),
                _ => None,
            }
        }

        fn lock(&self) -> MutexGuard<'_, SinkMode> {
            self.state.lock().unwrap_or_else(PoisonError::into_inner)
        }

        /// What a quiet stream means to the voice worker.
        ///
        /// A fault ends the stream, so it is reported as a stop. A pause is a
        /// deliberate silence from a recording that is still open, and an open
        /// stream that is still delivering is an idle device. Neither is a dead
        /// microphone, so neither may be reported as one. An open stream that
        /// delivered and then went silent past the staleness window is not
        /// delivering at all, and only that case is reported as stalled.
        ///
        /// A stream that has never delivered a block has no silence to measure,
        /// so `silence_for` answers `None` for it. Left there it would report
        /// `Live` for as long as the device stayed open without a callback,
        /// which is the one shape of dead microphone the worker can never see.
        /// Once such a stream is older than [`NEVER_DELIVERED_GRACE`] it is not
        /// slow to start, it is not delivering.
        fn capture_health(&self) -> crate::platform::CaptureHealth {
            if let Ok(fault) = self.faulted.lock() {
                if let Some(token) = *fault {
                    return crate::platform::CaptureHealth::Faulted(token.to_owned());
                }
            }
            if self.stopped.load(Ordering::Acquire) {
                return crate::platform::CaptureHealth::Absent;
            }
            // `silence_for` answers `None` for a paused or stopped stream, so a
            // deliberate pause still reports Live. The armed worker has no other
            // check for this: it stays armed on Live, and the staleness window
            // used when a press adopts a warm stream never ran while armed.
            let silence = match self.silence_for() {
                Some(silence) => Some(silence),
                None if !self.paused.load(Ordering::Acquire)
                    && self.delivered_samples.load(Ordering::Acquire) == 0 =>
                {
                    let age = self.born.elapsed();
                    (age >= NEVER_DELIVERED_GRACE).then_some(age)
                }
                None => None,
            };
            if silence.is_some_and(|silence| silence >= STALE_WARM_SILENCE) {
                return crate::platform::CaptureHealth::Stalled;
            }
            crate::platform::CaptureHealth::Live
        }

        fn set_audio_tap(&self, tap: Option<crate::platform::AudioTap>) {
            if let Ok(mut guard) = self.tap.lock() {
                *guard = tap;
            }
        }

        fn set_sample_rate(&self, rate: u32) {
            self.sample_rate.store(rate, Ordering::Release);
        }

        fn set_generation(&self, generation: u64) {
            self.generation.store(generation, Ordering::Release);
        }

        fn generation(&self) -> u64 {
            self.generation.load(Ordering::Acquire)
        }

        /// Takes one block from the capture callback.
        fn deliver(&self, samples: &[f32]) {
            let mut state = self.lock();
            if samples.is_empty()
                || self.stopped.load(Ordering::Acquire)
                || self.paused.load(Ordering::Acquire)
                || self.faulted.lock().map_or(true, |fault| fault.is_some())
            {
                return;
            }
            let invalid = samples.iter().position(|sample| !sample.is_finite());
            let samples = match invalid {
                Some(index) => &samples[..index],
                None => samples,
            };
            if invalid.is_some() {
                self.record_fault("input delivered an invalid PCM sample");
            }
            if samples.is_empty() {
                return;
            }
            let offset = self
                .delivered_samples
                .fetch_add(samples.len() as u64, Ordering::AcqRel);
            let tap = self.tap.lock().ok().and_then(|guard| guard.clone());
            let elapsed = match self.origin.lock() {
                Ok(origin) => origin.elapsed(),
                Err(poisoned) => poisoned.into_inner().elapsed(),
            };
            // Two different facts. `first_pcm` clocks the callback itself, which
            // is the device-open cost. `first_recorded` starts at
            // `start_recording`, so it is what a press actually waits for: on a
            // reused stream the callback has been running for a while and only
            // this number shows the press latency.
            // Cold startup also receives callbacks in `Discard` before the
            // recording subscribes. Those callbacks still prove device liveness.
            self.last_activity_us
                .store(self.now_us().max(1), Ordering::Release);
            self.delivered.store(true, Ordering::Release);
            if let Some(offset) = self.first_pcm.fire(self.born.elapsed()) {
                log::info!("first audio block reached the capture callback after {offset:?}");
            }
            if let Some(offset) = self.first_recorded.fire(elapsed) {
                self.recorded_at_us.store(
                    offset.as_micros().min(u128::from(u64::MAX)) as u64,
                    Ordering::Release,
                );
            }

            match &mut *state {
                SinkMode::Discard => {}
                SinkMode::Warm { preroll } => {
                    if let Ok(mut ring) = preroll.lock() {
                        ring.push(samples);
                    }
                }
                SinkMode::Recording {
                    buffer,
                    level,
                    chunk,
                    preroll,
                } => {
                    // Append before emitting. `stop` clones the buffer after
                    // flushing the emitter, so emitting first could deliver
                    // audio the returned recording does not contain.
                    if let Ok(mut buffer) = buffer.lock() {
                        buffer.extend_from_slice(samples);
                    }
                    // The same samples also become the next press's pre-roll, when
                    // this stream is going to be held afterwards. A bounded ring,
                    // so this keeps only the tail.
                    if let Some(preroll) = preroll {
                        if let Ok(mut ring) = preroll.lock() {
                            ring.push(samples);
                        }
                    }
                    if let Some(level) = level {
                        level.emit(samples);
                    }
                    if let Some(chunk) = chunk {
                        chunk.emit(samples);
                    }
                }
            }
            let recording = matches!(&*state, SinkMode::Recording { .. });
            drop(state);
            if let Some(tap) = tap {
                tap(&crate::platform::AudioTapBlock {
                    samples,
                    offset,
                    rate: self.sample_rate.load(Ordering::Acquire),
                    generation: self.generation.load(Ordering::Acquire),
                    recording,
                });
            }
        }

        /// Drain pre-roll and subscribe under the same lock used by `deliver`.
        #[cfg(test)]
        fn start_recording(
            &self,
            level: Option<Arc<LevelEmitter>>,
            chunk: Option<Arc<ChunkEmitter>>,
            preroll: Option<Arc<Mutex<Preroll>>>,
        ) -> (Arc<Mutex<Vec<f32>>>, usize) {
            self.start_recording_trimmed(level, chunk, preroll, None, None, usize::MAX)
        }

        /// Starts a recording and applies a wake boundary to the warm seed
        /// before the chunk callback sees it, so a streaming consumer never
        /// receives the start phrase. The stored origin is the first kept
        /// sample, which is what the recorder's timeline uses.
        ///
        /// `manual_preroll` is the pre-roll a manual press keeps, in samples.
        /// `usize::MAX` keeps the whole ring, which is what a caller without a
        /// device rate (a test) asks for.
        fn start_recording_trimmed(
            &self,
            level: Option<Arc<LevelEmitter>>,
            chunk: Option<Arc<ChunkEmitter>>,
            preroll: Option<Arc<Mutex<Preroll>>>,
            keep_from_sample: Option<u64>,
            seed_override: Option<(u64, Vec<f32>)>,
            manual_preroll: usize,
        ) -> (Arc<Mutex<Vec<f32>>>, usize) {
            let mut state = self.lock();
            let (mut seed, seed_origin) = match seed_override {
                Some((origin, samples)) => {
                    let mut seed = samples;
                    // The worker was blocked on the sidecar while this audio
                    // arrived, so its seed ends behind the live head. Keep the
                    // warm ring tail that follows it so the wait is not lost.
                    let seed_end = origin + seed.len() as u64;
                    if let SinkMode::Warm {
                        preroll: warm_preroll,
                    } = &*state
                    {
                        let mut warm = warm_preroll.lock().unwrap_or_else(PoisonError::into_inner);
                        let delivered = self.delivered_samples.load(Ordering::Acquire);
                        let tail = warm.drain();
                        let tail_start = delivered.saturating_sub(tail.len() as u64);
                        if seed_end > tail_start {
                            let skip = (seed_end - tail_start) as usize;
                            if skip < tail.len() {
                                seed.extend_from_slice(&tail[skip..]);
                            }
                        } else {
                            // The ring is sized to the handoff window, so this is
                            // the fallback for a stream that stalled or has not
                            // filled yet. Pad the gap with silence so later stop
                            // positions still map to the live stream; joining the
                            // ranges would shift every one of them.
                            seed.resize(seed.len() + (tail_start - seed_end) as usize, 0.0);
                            seed.extend_from_slice(&tail);
                        }
                    }
                    (seed, origin)
                }
                None => {
                    let mut seed = match &*state {
                        SinkMode::Warm {
                            preroll: warm_preroll,
                        } => warm_preroll
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .drain(),
                        _ => Vec::new(),
                    };
                    // The ring holds the wake handoff window, so a manual press
                    // takes only the pre-roll the user configured.
                    if seed.len() > manual_preroll {
                        seed.drain(..seed.len() - manual_preroll);
                    }
                    let origin = self
                        .delivered_samples
                        .load(Ordering::Acquire)
                        .saturating_sub(seed.len() as u64);
                    (seed, origin)
                }
            };
            let mut buffer_origin = seed_origin;
            if let Some(keep_from) = keep_from_sample {
                let drop = crate::voice_activation::boundary::leading_drop(seed_origin, keep_from)
                    .min(seed.len());
                if drop != 0 {
                    seed.drain(..drop);
                    buffer_origin = buffer_origin.saturating_add(drop as u64);
                }
            }
            let seed_len = seed.len();
            self.recording_origin
                .store(buffer_origin, Ordering::Release);
            // The recording's first live sample arrives at this stream position.
            // A cold start discarded blocks before now, and the stop boundary
            // counts them, so the rebase subtracts this.
            self.recording_subscribed_at.store(
                self.delivered_samples.load(Ordering::Acquire),
                Ordering::Release,
            );
            let seed_queued = chunk
                .as_ref()
                .is_some_and(|chunk| chunk.buffer_samples(&seed));
            let buffer = Arc::new(Mutex::new(seed));
            self.stopped.store(false, Ordering::Release);
            if self.paused.swap(false, Ordering::AcqRel) {
                self.close_pause_interval();
            }
            self.paused_total_us.store(0, Ordering::Release);
            self.restart_press_clock();
            *state = SinkMode::Recording {
                buffer: Arc::clone(&buffer),
                level,
                chunk: chunk.clone(),
                preroll,
            };
            drop(state);
            // A racing callback can dispatch the seed with live audio, but
            // cannot put live samples in front of it. Do not call out under the lock.
            if let Some(chunk) = chunk.filter(|_| seed_queued) {
                chunk.dispatch_if_due();
            }
            (buffer, seed_len)
        }

        /// Absolute index, on this stream's timeline, of the buffer's first
        /// sample, captured when the recording started. Zero before any start.
        fn recording_origin(&self) -> u64 {
            self.recording_origin.load(Ordering::Acquire)
        }

        /// The stream position where the recording's first live sample was
        /// delivered, captured when the recording subscribed.
        fn recording_subscribed_at(&self) -> u64 {
            self.recording_subscribed_at.load(Ordering::Acquire)
        }

        #[cfg(test)]
        /// How long after the stream started its first block arrived.
        ///
        /// `None` when no block has arrived at all, which is the dead-on-arrival
        /// case rather than a fast one, so it is reported as absent instead of
        /// as zero. This is the number a start is judged on: it is the device
        /// open, not the press latency, which `first_recorded` measures.
        fn first_pcm_wait(&self) -> Option<Duration> {
            self.first_pcm.elapsed()
        }

        /// How long since this sink last received a block.
        ///
        /// `None` when it has never received one, which is different from a long
        /// time and is what a device that failed to start looks like.
        fn silence_for(&self) -> Option<Duration> {
            if self.paused.load(Ordering::Acquire) || self.stopped.load(Ordering::Acquire) {
                return None;
            }
            let last = self.last_activity_us.load(Ordering::Acquire);
            if last == 0 {
                return None;
            }
            Some(Duration::from_micros(self.now_us().saturating_sub(last)))
        }

        /// Records an error the host reported while this stream was running.
        ///
        /// Only a fatal fault is remembered. A transient one is a condition the
        /// host has already recovered from, and remembering it would retire a
        /// perfectly good stream on the next press.
        ///
        /// The first fault wins: the stream is already gone, and a second error
        /// from a dying backend says nothing new.
        fn record_fault(&self, message: &str) {
            let fault = if message.contains("overrun lost audio samples") {
                crate::platform::stream_fault::StreamFault::Fatal
            } else {
                crate::platform::stream_fault::classify_stream_fault(message)
            };
            // The callback runs on the host's audio thread and, on ALSA, once
            // per poll iteration. Some errors repeat for as long as the broken
            // stream is alive, so only the first few are written in full and the
            // rest are counted and dropped: a log that is nothing but one
            // repeated line is how the useful one before it gets lost.
            let seen = self.faults_reported.fetch_add(1, Ordering::AcqRel) + 1;
            if seen <= FAULT_LOG_LIMIT {
                log::error!("capture stream error ({}): {message}", fault.as_str());
                if seen == FAULT_LOG_LIMIT {
                    log::warn!(
                        "further capture stream errors on this stream will be counted, not logged"
                    );
                }
            }
            if fault != crate::platform::stream_fault::StreamFault::Fatal {
                return;
            }
            if let Ok(mut guard) = self.faulted.lock() {
                if guard.is_none() {
                    // Stamped with the token, under the same lock and on the
                    // clock the sink was born on, so the stop path cannot see one
                    // without the other. The first token wins, so the stamp is
                    // the moment *this* recording lost its device, not the moment
                    // the host last complained.
                    self.fault_at_us
                        .store(self.now_us().max(1), Ordering::Release);
                    *guard = Some(fault.as_str());
                    log::error!(
                        "capture stream is gone ({}) after {seen} error(s); it will not be reused",
                        fault.as_str()
                    );
                }
            }
        }

        /// The token of the fault that ended this stream, if one did.
        ///
        /// Distinct from staleness: a stale stream is one that has stopped
        /// delivering and may yet recover, while this is the host saying it will
        /// not. Only this one justifies reporting a short recording as an error
        /// rather than as a quiet one, which is why the token is returned rather
        /// than a bare boolean.
        fn fault_token(&self) -> Option<&'static str> {
            self.fault_reads.fetch_add(1, Ordering::AcqRel);
            self.faulted.lock().ok().and_then(|guard| *guard)
        }

        /// How many times the fault token has been read.
        ///
        /// Only used by the test that proves a whole recording does not pay the
        /// bounded late-fault wait. A clock assertion cannot say that on a loaded
        /// runner -- 5 ms is scheduling noise -- so the question is asked as
        /// "was the token read at all", which is the thing the wait is gated on.
        #[cfg(test)]
        fn fault_reads(&self) -> usize {
            self.fault_reads.load(Ordering::Acquire)
        }

        /// Whether any block has ever arrived on this stream.
        fn has_delivered(&self) -> bool {
            self.delivered.load(Ordering::Acquire)
        }

        /// How long this sink has existed.
        ///
        /// Used to decide whether a stream that has delivered nothing is still
        /// starting or is broken. The origin is reset on resume, so a stream
        /// taken out of a pause gets a fresh grace rather than being condemned
        /// for the time it spent paused.
        fn age_of_stream(&self) -> Duration {
            match self.origin.lock() {
                Ok(origin) => origin.elapsed(),
                Err(poisoned) => poisoned.into_inner().elapsed(),
            }
        }

        /// Records that the stream was paused or resumed by the app.
        ///
        /// A pause is deliberate, so it must not be mistaken for a dead device
        /// by the staleness check; a resume just restarts the window.
        fn set_paused(&self, paused: bool) {
            if !paused {
                // Resuming brings the stream back, so it is no longer stopped.
                self.stopped.store(false, Ordering::Release);
            }
            // The pause is an interval, and the accounting below has to see the
            // transition exactly once: a second `set_paused(true)` must not
            // restart the clock, or the first paused stretch disappears from the
            // total.
            let was_paused = self.paused.swap(paused, Ordering::AcqRel);
            if paused && !was_paused {
                self.paused_at_us
                    .store(self.now_us().max(1), Ordering::Release);
            } else if !paused && was_paused {
                self.close_pause_interval();
            }
            if !paused {
                self.restart_callback_grace();
            }
        }

        fn restart_callback_grace(&self) {
            if let Ok(mut origin) = self.origin.lock() {
                *origin = Instant::now();
            }
            if self.has_delivered() {
                self.last_activity_us
                    .store(self.now_us().max(1), Ordering::Release);
            }
        }

        /// Microseconds since this sink was built, on a clock nothing resets.
        fn now_us(&self) -> u64 {
            self.born.elapsed().as_micros().min(u128::from(u64::MAX)) as u64
        }

        /// Folds an open pause interval into the total, once.
        fn close_pause_interval(&self) {
            let began = self.paused_at_us.swap(0, Ordering::AcqRel);
            if began == 0 {
                return;
            }
            let now = self.now_us();
            let spent = now.saturating_sub(began);
            self.paused_total_us.fetch_add(spent, Ordering::AcqRel);
        }

        /// How long this stream has spent deliberately paused, including a pause
        /// that is still open.
        ///
        /// Used to subtract the pause from the recording's expected length. A
        /// pause is the user's own decision, so counting it as time the stream
        /// failed to deliver would report every paused dictation as a capture
        /// that died partway through — the exact signal the fault path exists to
        /// make trustworthy.
        fn paused_for(&self) -> Duration {
            let mut total = self.paused_total_us.load(Ordering::Acquire);
            let began = self.paused_at_us.load(Ordering::Acquire);
            if began != 0 {
                total = total.saturating_add(self.now_us().saturating_sub(began));
            }
            Duration::from_micros(total)
        }

        /// Whether the device was paused and not yet resumed.
        ///
        /// Test-only now: production reads the pause from `StopOutcome`, because
        /// the stop clears the flag before the caller can ask. Kept as the
        /// observation of the state the tests need.
        #[cfg(test)]
        fn is_paused(&self) -> bool {
            self.paused.load(Ordering::Acquire)
        }

        /// Restarts the press clock without touching the recording.
        ///
        /// Used after a pause. The buffer, the level emitter and the chunk
        /// emitter all keep their own state; only the measurement of "how long
        /// after the press did the first sample arrive" is restarted, because
        /// for a resumed recording that interval includes the pause.
        fn restart_press_clock(&self) {
            if let Ok(mut origin) = self.origin.lock() {
                *origin = Instant::now();
            }
            self.first_recorded.reset();
            self.recorded_at_us.store(0, Ordering::Release);
        }

        /// Stops feeding a recording and, when a preroll ring is supplied,
        /// leaves the stream warm and collecting for the next start.
        ///
        /// Returns whether the stream was paused, alongside the chunk emitter.
        /// The flag is cleared here, so a caller that asks the sink afterwards
        /// always hears "not paused" — which is exactly how a paused recording
        /// came to be left warm and asleep, and why the answer is returned rather
        /// than left to be read on the other side of this call.
        fn stop_recording(&self, preroll: Option<Arc<Mutex<Preroll>>>) -> StopOutcome {
            let mut state = self.lock();
            // Read the mark while the sink lock is held, so no capture callback
            // is mid-push and every sample counted here belongs to this take.
            let preroll_total = preroll
                .as_ref()
                .map(|ring| ring.lock().unwrap_or_else(PoisonError::into_inner).total());
            self.stopped.store(preroll.is_none(), Ordering::Release);
            // A stop during a pause ends the pause: the interval is closed here
            // so the figure the stop path reads includes it.
            let was_paused = self.paused.swap(false, Ordering::AcqRel);
            if was_paused {
                self.close_pause_interval();
                if preroll.is_some() {
                    self.restart_callback_grace();
                }
            }
            let previous = std::mem::replace(
                &mut *state,
                match preroll {
                    Some(preroll) => SinkMode::Warm { preroll },
                    None => SinkMode::Discard,
                },
            );
            StopOutcome {
                emitter: match previous {
                    SinkMode::Recording { chunk, .. } => chunk,
                    _ => None,
                },
                was_paused,
                preroll_total,
            }
        }
    }

    /// How far behind the wall clock a recording's sample count may fall before
    /// the gap is worth reporting.
    ///
    /// The two figures are never exactly equal: the sample count is quantised by
    /// the device buffer, the wall clock starts before the first block and stops
    /// after the last, and a device delivering a large buffer can be a whole
    /// buffer behind at the moment of the stop. Anything under this is ordinary
    /// accounting noise, not evidence of a stream that died.
    const CAPTURE_GAP_TOLERANCE: Duration = Duration::from_millis(500);

    /// Whether a recording contains materially less audio than the time it was
    /// open, after allowing for that noise.
    ///
    /// A relative term as well as an absolute one: a 30-second dictation that
    /// lost 600 ms is not the defect this looks for, while a 900 ms recording
    /// that gained 5 seconds of wall clock is.
    /// How much audio a fault must have cost before it is worth telling the user
    /// about.
    ///
    /// A late error callback costs at most the one buffer that was in flight when
    /// the device went away, so a few tens of milliseconds. Anything larger is
    /// audio that was recorded into a stream that had already stopped.
    ///
    /// Deliberately not [`elapsed_gap_is_suspicious`]: that asks whether a gap is
    /// statistically odd, and its relative term means a genuine death near the
    /// end of a long dictation falls under it — five seconds lost out of sixty is
    /// 8 %, so a rule meant to catch suspicious silence would silence the one
    /// case worth reporting. This is a much smaller absolute floor.
    const FAULT_GAP_TOLERANCE: Duration = Duration::from_millis(250);

    /// The fault token to report to the user, which drops one that lost no audio.
    ///
    /// The host's error callback runs on its own thread and can land after the
    /// final block was already delivered, so a `fatal` token does not by itself
    /// prove the recording was shortened. Telling the user to check a cable for a
    /// whole dictation is worse than saying nothing: it is a false alarm on a
    /// working microphone. The token is still what decides whether the stream is
    /// reused, and that decision is made from the unfiltered value.
    fn reported_capture_fault(
        reported: Option<String>,
        captured: Duration,
        expected: Duration,
    ) -> Option<String> {
        reported.filter(|_| expected.saturating_sub(captured) >= FAULT_GAP_TOLERANCE)
    }

    // A short press may end before the first new callback. A material take
    // with a seed and no live samples must not look like a successful recording.
    fn seed_only_capture(samples: usize, seed: usize, expected: Duration) -> bool {
        seed > 0 && samples <= seed && expected >= FAULT_GAP_TOLERANCE
    }

    /// How long the stop path will wait for a fault the host reports late.
    ///
    /// The host's error callback runs on a thread it chooses, and on Windows it
    /// can run after the stop has already read the token: the recording is
    /// shortened, the token is read as `None`, and the user gets a short
    /// transcript with no notice -- the exact silent death the fault path
    /// exists to report.
    ///
    /// There is no lock to take that would order the two, and waiting
    /// indefinitely means blocking a stop on an audio thread the host may have
    /// already wedged. So the wait is bounded and short. It is only paid when the
    /// recording came up short, which is the only case where a late fault could
    /// change what the user is told: a whole recording is never reported as
    /// shortened whatever arrives afterwards.
    const LATE_FAULT_WAIT: Duration = Duration::from_millis(50);

    /// How often the bounded wait re-reads the token.
    /// How long the voice worker waits for the capture layer to answer a health
    /// query on its quiet path. The manager thread answers in microseconds when it
    /// is healthy, and a manager that cannot answer this quickly is not delivering
    /// audio either.
    const CAPTURE_HEALTH_TIMEOUT: Duration = Duration::from_millis(50);

    /// How long a resume waits for the capture worker to put the held stream
    /// back.
    ///
    /// The answer itself is cheap, but reopening a device is not: a cold open is
    /// hundreds of milliseconds, and a driver that has just come back from a
    /// suspend can take longer. Two seconds leaves room for one open on a slow
    /// device while still bounding the resume episode.
    const CAPTURE_RECOVERY_TIMEOUT: Duration = Duration::from_secs(2);

    /// How long a resume waits for the held stream to prove it still delivers.
    ///
    /// A resume is the one moment a stream can be alive and silent at once. The
    /// host invalidates the endpoint, the callback stops, and the sink keeps the
    /// timestamp of its last block, so every cheap health fact still looks fine.
    /// Asking for one block separates "the device survived" from "the object
    /// survived", which is the difference between reporting the microphone as
    /// ready and starting a dictation that records nothing.
    const CAPTURE_RESUME_PROOF: Duration = Duration::from_millis(400);

    /// How often [`LocalRecordingManager::warm_delivers_within`] re-reads the
    /// delivered-sample counter while it waits for that block.
    const CAPTURE_RESUME_POLL: Duration = Duration::from_millis(20);

    const LATE_FAULT_POLL: Duration = Duration::from_millis(5);

    /// Reads the token again for up to [`LATE_FAULT_WAIT`], if the recording
    /// came up short.
    ///
    /// Returns the token that was already known when it does not wait, so the
    /// caller can use the result unconditionally. Polling rather than a channel
    /// because the callback must stay bounded and lock-free in the fatal case:
    /// adding a sender to it means adding a send to the audio thread for every
    /// error, including the storms `FAULT_LOG_LIMIT` exists to survive.
    fn drain_late_fault(
        sink: &StreamSink,
        known: Option<String>,
        captured: Duration,
        expected: Duration,
    ) -> Option<String> {
        if known.is_some() || expected.saturating_sub(captured) < FAULT_GAP_TOLERANCE {
            return known;
        }
        let deadline = Instant::now() + LATE_FAULT_WAIT;
        loop {
            if let Some(token) = sink.fault_token() {
                return Some(token.to_string());
            }
            if Instant::now() >= deadline {
                return known;
            }
            std::thread::sleep(LATE_FAULT_POLL);
        }
    }

    /// How long the recording itself captured audio.
    ///
    /// A warm start seeds the buffer with the pre-roll, so the buffer holds up to
    /// two seconds of audio from *before* the press. Crediting that to the
    /// recording makes a stream that died two seconds in look complete, and the
    /// whole point of measuring captured-against-expected is to notice exactly
    /// that. So the seed is subtracted, and audio recorded before the press is
    /// never counted as delivered during it.
    ///
    /// Returns `None` when nothing was captured after the press, which the caller
    /// distinguishes from a zero-length capture: a cold press that captured
    /// nothing is the fault path's job, not a division by zero.
    fn captured_duration(
        total_samples: usize,
        seed_samples: usize,
        sample_rate: u32,
    ) -> Option<Duration> {
        let captured = total_samples.saturating_sub(seed_samples);
        if captured == 0 || sample_rate == 0 {
            return None;
        }
        Some(Duration::from_secs_f64(
            captured as f64 / f64::from(sample_rate),
        ))
    }

    fn elapsed_gap_is_suspicious(captured: Duration, expected: Duration) -> bool {
        if expected <= captured {
            return false;
        }
        let missing = expected - captured;
        if missing < CAPTURE_GAP_TOLERANCE {
            return false;
        }
        // A tenth of the recording, so short recordings are held to the
        // tolerance above while long ones are judged proportionally.
        missing.as_millis() * 10 >= expected.as_millis().max(1)
    }

    /// What a stop needs to know about the recording it ended.
    ///
    /// Both fields are facts the sink knows and the caller cannot learn after
    /// the stop has happened, so the stop returns them instead of leaving them to
    /// be read on the wrong side of the state change.
    struct StopOutcome {
        /// The emitter holding this recording's unflushed audio, if it had one.
        emitter: Option<Arc<ChunkEmitter>>,
        /// Whether the stream was paused when the stop arrived.
        was_paused: bool,
        /// The preroll ring's absolute sample count at the moment the sink
        /// switched to warm. The stop path removes only the audio pushed before
        /// it, so PCM captured after the handoff survives.
        preroll_total: Option<u64>,
    }

    /// Milliseconds meaning "hold the device until something closes it".
    ///
    /// A sentinel rather than a second flag, so the policy is one number. A
    /// finite hold and an indefinite one differ only in whether a timer is
    /// scheduled, and every reader then has one value to interpret instead of
    /// two that can disagree.
    const WARM_FOREVER_MS: u64 = u64::MAX;

    /// How long a warm stream may deliver nothing before it is presumed dead.
    ///
    /// A running input stream delivers blocks continuously, so a stream that has
    /// produced nothing for this long is either not running or its device went
    /// away. The window has to be long enough to cover a normal buffer cadence
    /// with a slow host, and short enough that a press during a dead stream
    /// still reopens rather than handing the user a silent recording.
    const STALE_WARM_SILENCE: Duration = Duration::from_millis(750);

    /// How long an open stream may deliver nothing at all before it is presumed
    /// dead rather than slow to start.
    ///
    /// `silence_for` measures from the last block, so it cannot describe a stream
    /// that never delivered one. A device that opens and then stays silent is
    /// only distinguishable from a device still starting up by how long it has
    /// been open. Five seconds covers a Bluetooth headset bringing its profile
    /// up, and matches the window the activation worker already waits before it
    /// asks the capture layer what a quiet stream means.
    const NEVER_DELIVERED_GRACE: Duration = Duration::from_secs(5);

    /// How many errors from one stream are written in full before the rest are
    /// only counted. Small on purpose: the first error is the informative one.
    const FAULT_LOG_LIMIT: u64 = 5;

    struct LatestStartup {
        summary: AudioStartupSummary,
        first_pcm: Option<Arc<FirstPcmSignal>>,
    }

    /// Audio captured after the wake phrase on the sink identified by
    /// `generation`, waiting for the take it belongs to.
    struct WakeSeed {
        origin: u64,
        sample_rate: u32,
        generation: u64,
        samples: Vec<f32>,
        /// The device the seed was captured on, so a cold reopen carries it only
        /// when it reopens the same source.
        device_label: Option<String>,
    }

    /// A wake seed carried into a cold reopen.
    struct ColdWakeSeed {
        /// The wake boundary, in `source_rate` sample units.
        origin: u64,
        samples: Vec<f32>,
        /// The rate the origin and the caller's wake boundary are expressed in.
        source_rate: u32,
    }

    /// The label of the stream that produced `generation`, from the active
    /// recording first and the warm stream second. No match means no label, and
    /// the seed is then dropped by a cold reopen rather than carried across
    /// devices.
    fn seed_label_for_generation(
        active: Option<(u64, Option<String>)>,
        warm: Option<(u64, Option<String>)>,
        generation: u64,
    ) -> Option<String> {
        if let Some((active_generation, label)) = active {
            if active_generation == generation {
                return label;
            }
        }
        match warm {
            Some((warm_generation, label)) if warm_generation == generation => label,
            _ => None,
        }
    }

    pub struct LocalRecordingManager {
        inner: Mutex<Option<ActiveRecording>>,
        preferred_input_name: Arc<Mutex<Option<String>>>,
        last_successful_device: Arc<Mutex<Option<CachedDeviceInfo>>>,
        selection_generation: AtomicU64,
        /// The running stream nobody is recording from, if one is held.
        warm: Mutex<Option<WarmStream>>,
        linger_deadline: std::cell::Cell<Option<(Instant, u64)>>,
        unresolved_stream: std::cell::RefCell<Option<Stream>>,
        release_blocked: std::cell::Cell<bool>,
        /// Bumped by every request to close at a deadline. A linger thread only
        /// closes the stream if its generation is still the current one, which
        /// is how a renewed hold cancels a pending close instead of racing it.
        linger_generation: Arc<AtomicU64>,
        /// The hold policy, in milliseconds. Zero means every press opens a
        /// device; `WARM_FOREVER_MS` means hold until closed; anything else is
        /// the window a stopped recording stays open for.
        linger_ms: Arc<AtomicU64>,
        /// Bumped on every policy change. A continuation that captured a
        /// snapshot before the change must not apply it over the newer value.
        linger_policy_generation: Arc<AtomicU64>,
        /// How much audio from before a press to keep, in microseconds.
        preroll_micros: Arc<AtomicU64>,
        /// Held across a warm open so a press arriving mid-open waits for it
        /// instead of building a second stream on the same device.
        warm_open_gate: Arc<Mutex<()>>,
        /// How many warm opens got past every guard and touched the device.
        ///
        /// Test-visible, and the only way to observe the decision `open_warm`
        /// makes after taking the gate: on a host with no capture device every
        /// path ends in the same failed open and an empty warm slot, so
        /// "declined" and "proceeded and failed" are indistinguishable from
        /// outside. Counting attempts separates them.
        warm_open_attempts: Arc<std::sync::atomic::AtomicU64>,
        /// The tail of recent audio, filled while nothing is recording.
        preroll: Arc<Mutex<Preroll>>,
        /// The most recent capture start, for `capture_startup_timing`.
        last_startup: Mutex<Option<LatestStartup>>,
        /// The native voice-activation tap, applied to every sink this manager
        /// builds so a rebuilt device keeps feeding recognition.
        audio_tap: Arc<Mutex<Option<crate::platform::AudioTap>>>,
        /// Audio captured after the wake phrase, waiting for the take it
        /// belongs to. Drained once, by the next voice-activated start. Carries
        /// the generation of the sink that captured it.
        wake_seed: Mutex<Option<WakeSeed>>,
        /// Bumped each time this manager builds a sink, so a wake seed or stop
        /// boundary can be tied to the stream that produced it.
        sink_generation: std::cell::Cell<u64>,
        /// Bumped each time resume recovery proves the microphone works again.
        ///
        /// The voice activation worker reports the microphone unavailable when a
        /// quiet stream stops delivering, and it has no way to tell that verdict
        /// from a real device loss. This counter is the evidence that voids it.
        ///
        /// Shared with the caller because the read must not wait on this thread:
        /// a query that times out would answer zero, and zero after a proven
        /// recovery reads as a new recovery and re-arms a real failure.
        resume_recoveries: Arc<AtomicU64>,
    }

    struct ActiveRecording {
        /// `Some` while this recording owns its stream. Taken by `stop` when the
        /// stream is handed back to the warm slot instead of closed.
        stream: Option<Stream>,
        /// The sink the recording's callback feeds, and the handle `stop` uses
        /// to leave the same stream warm.
        sink: Option<Arc<StreamSink>>,
        /// The preroll ring to resume collecting into after this recording, or
        /// `None` when the microphone should close at stop.
        preroll_after_stop: Option<Arc<Mutex<Preroll>>>,
        /// How many of this recording's samples were captured *before* the press.
        ///
        /// A warm start seeds the buffer with the pre-roll, so the sample count
        /// covers more wall time than the recording was open. Subtracting this
        /// is what keeps "captured" honest: without it, two seconds of pre-press
        /// audio would mask two seconds of stream that died, and the fault that
        /// exists to reveal a short recording would never fire.
        seed_samples: usize,
        /// Absolute index, on the stream's timeline, of the buffer's first
        /// sample. The stop trim maps an absolute phrase boundary onto a buffer
        /// index by subtracting this.
        buffer_origin: u64,
        /// Whether the buffer was seeded from a previous stream (a cold open)
        /// rather than this sink's own pre-roll. A cold seed's live samples
        /// start at zero on this sink, so the stop boundary needs the seed
        /// length added before it indexes the buffer.
        cold_seed: bool,
        start: Instant,
        buffer: Option<Arc<Mutex<Vec<f32>>>>,
        sample_rate: u32,
        device_label: String,
        preferred: Option<String>,
        channels: usize,
    }

    struct WarmStream {
        stream: Stream,
        sink: Arc<StreamSink>,
        /// The device preference the stream was opened for. A start whose
        /// preference differs rebuilds rather than recording the wrong device.
        preferred: Option<String>,
        sample_rate: u32,
        channels: usize,
        device_label: String,
    }

    /// Rate limiter shared by the level and chunk emitters.
    ///
    /// Both callbacks arrive at buffer rate and must not reach the webview at
    /// that rate, so each keeps its own window. Deciding and advancing the
    /// window happen under the same lock: taking the timestamp twice would let
    /// two callers in the same window both be told they could emit.
    struct Throttle {
        interval: Duration,
        last_emit: Mutex<Option<Instant>>,
    }

    impl Throttle {
        fn new(interval: Duration) -> Self {
            Self {
                interval,
                last_emit: Mutex::new(None),
            }
        }

        /// Whether the caller may emit now, consuming one slot of the window.
        fn should_emit(&self) -> bool {
            let now = Instant::now();
            let mut guard = match self.last_emit.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let should_send = match *guard {
                Some(last) => now.duration_since(last) >= self.interval,
                None => true,
            };
            if should_send {
                *guard = Some(now);
            }
            should_send
        }
    }

    struct LevelEmitter {
        callback: LevelCallback,
        throttle: Throttle,
    }

    impl LevelEmitter {
        fn new(callback: LevelCallback) -> Arc<Self> {
            Arc::new(Self {
                callback,
                throttle: Throttle::new(LEVEL_DISPATCH_INTERVAL),
            })
        }

        fn emit(&self, samples: &[f32]) {
            if samples.is_empty() {
                return;
            }

            if !self.throttle.should_emit() {
                return;
            }

            let levels = compute_level_bins(samples);
            (self.callback)(levels);
        }
    }

    struct ChunkEmitter {
        callback: ChunkCallback,
        throttle: Throttle,
        buffer: Mutex<Vec<f32>>,
        /// Serialises claiming an offset with handing the chunk to the
        /// callback, so two dispatches cannot reach the callback in the
        /// opposite order to the one their offsets were claimed in.
        ///
        /// `buffer` alone is not enough. Taking the index and advancing the
        /// counter inside the buffer lock makes each index unique, but the
        /// callback was invoked after that lock was released, so a thread
        /// that had already claimed the next index could deliver first. The
        /// webview appends each chunk at the offset it is handed, so it saw
        /// a gap in a stream with no gap in it. This lock is separate from
        /// `buffer` so the audio callback keeps buffering while a chunk is
        /// in flight; it is only ever taken by a dispatch.
        dispatch: Mutex<()>,
        emitted_samples: AtomicU64,
    }

    impl ChunkEmitter {
        fn new(callback: ChunkCallback) -> Arc<Self> {
            Arc::new(Self {
                callback,
                throttle: Throttle::new(CHUNK_DISPATCH_INTERVAL),
                buffer: Mutex::new(Vec::new()),
                dispatch: Mutex::new(()),
                emitted_samples: AtomicU64::new(0),
            })
        }

        fn emit(&self, samples: &[f32]) {
            if self.buffer_samples(samples) {
                self.dispatch_if_due();
            }
        }

        fn buffer_samples(&self, samples: &[f32]) -> bool {
            if samples.is_empty() {
                return false;
            }
            if let Ok(mut buffer) = self.buffer.lock() {
                buffer.extend_from_slice(samples);
                true
            } else {
                false
            }
        }

        fn dispatch_if_due(&self) {
            if self.throttle.should_emit() {
                self.dispatch_buffered_chunk();
            }
        }

        /// Hand the buffered samples to the callback together with the
        /// absolute index of their first sample in the recording.
        ///
        /// Taking the index and advancing the counter under the same lock the
        /// buffer is drained with is what makes the index unique. Doing the
        /// `fetch_add` after releasing the lock would let a second dispatch
        /// read the pre-advance value and hand out a duplicate index, and a
        /// duplicate makes the webview treat the stream as discontinuous.
        ///
        /// The callback runs while `dispatch` is still held, so the order the
        /// offsets were claimed in is the order the webview receives them in.
        /// A dispatch takes `dispatch` before `buffer` and never the other way
        /// round, so the two cannot deadlock against each other.
        fn dispatch_buffered_chunk(&self) {
            let _in_order = self.dispatch.lock().unwrap_or_else(PoisonError::into_inner);
            let (chunk, offset) = {
                let mut buffer = self.buffer.lock().unwrap_or_else(PoisonError::into_inner);
                if buffer.is_empty() {
                    return;
                }
                let chunk = std::mem::take(&mut *buffer);
                let offset = self.emitted_samples.load(Ordering::Relaxed);
                self.emitted_samples
                    .fetch_add(chunk.len() as u64, Ordering::Relaxed);
                (chunk, offset)
            };
            const LIMIT: usize = crate::platform::MAX_CHUNK_EVENT_SAMPLES;
            if chunk.len() <= LIMIT {
                (self.callback)(chunk, offset);
            } else {
                for (index, part) in chunk.chunks(LIMIT).enumerate() {
                    (self.callback)(part.to_vec(), offset + (index * LIMIT) as u64);
                }
            }
        }

        fn flush(&self) {
            self.dispatch_buffered_chunk();
        }
    }

    impl ActiveRecording {
        /// The stream this recording owns, or `NotRecording` once it has been
        /// handed back to the warm slot.
        fn stream_ref(&self) -> Result<&Stream, RecordingError> {
            self.stream.as_ref().ok_or(RecordingError::NotRecording)
        }

        /// Closes the stream this recording owns, if it still owns one.
        ///
        /// For the paths that build a recording and then cannot publish it. The
        /// stream is paused before it is dropped for the same reason
        /// `retire_stream` does it: dropping a live capture stream is not the
        /// same as closing one, and the device can stay held.
        fn release(mut self, manager: &LocalRecordingManager) {
            if let Some(stream) = self.stream.take() {
                manager.retire_stream(stream);
            }
        }
    }

    /// How long a hold may go without producing a single block before it is
    /// presumed broken.
    ///
    /// Shorter than the staleness window, because this covers the case that
    /// matters most: the device opened and `play` returned, but the host never
    /// called back. Nothing proves the microphone works except a block arriving.
    const WARM_READY_GRACE: Duration = Duration::from_millis(250);

    /// Why a held stream is being reopened.
    ///
    /// The two callers differ in more than the device they may open, and
    /// carrying that as one boolean is what let a device change inherit the
    /// resume proof and drop a slow-starting replacement.
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum ReopenReason {
        /// The machine resumed and the held stream cannot serve a press.
        ResumeRecovery,
        /// The device set changed under the held stream.
        DeviceChange,
    }

    impl ReopenReason {
        /// Resume recovery keeps the user on the microphone they chose. A device
        /// change does not: the device they chose is the one that just went away,
        /// and the ranked list is how capture continues on the hardware that is
        /// left.
        fn strict_device(self) -> bool {
            matches!(self, Self::ResumeRecovery)
        }

        /// Only a resume has to prove the replacement delivers. A device that
        /// takes longer than the ready grace to start is still the best device
        /// available after a change, and closing it would leave no hold at all; a
        /// resume that cannot produce a block has not recovered the microphone.
        fn requires_delivery(self) -> bool {
            matches!(self, Self::ResumeRecovery)
        }
    }

    /// What a reopen left the manager holding.
    ///
    /// A boolean could not say which of these happened, so "a stream opened and
    /// then stayed silent" read as "the hold policy asked for no replacement",
    /// and the resume reported the dead microphone as recovered.
    enum WarmReopen {
        /// A replacement is held and, when the caller required it, delivered.
        Reopened,
        /// A replacement opened and stayed silent, so it was closed again.
        Silent,
        /// Nothing is held, and not because a replacement failed.
        Released,
    }

    impl WarmStream {
        fn matches_preference(&self, preferred: Option<&str>) -> bool {
            preferred.is_none_or(|wanted| {
                self.preferred
                    .as_deref()
                    .is_some_and(|opened| wanted.eq_ignore_ascii_case(opened))
            })
        }

        /// Whether this stream has stopped delivering audio.
        ///
        /// A running stream that delivers nothing is the failure this catches:
        /// the device was unplugged, or the host stopped calling the callback
        /// after the machine woke from sleep. Reusing it would hand the press a
        /// stream that never produces a sample.
        fn is_silent_for(&self, window: Duration) -> bool {
            self.sink
                .silence_for()
                .map(|silence| silence >= window)
                .unwrap_or(false)
        }

        /// Whether this stream has ever delivered a block.
        ///
        /// Distinct from "has stopped": a stream that has never delivered
        /// anything has not stopped, and `silence_for` returns `None` for it, so
        /// the staleness check alone reads a dead-on-arrival device as healthy.
        fn has_delivered(&self) -> bool {
            self.sink.has_delivered()
        }

        /// Whether this stream may be handed to a press.
        ///
        /// A stream that has delivered nothing is only trustworthy while it is
        /// still inside its start-up grace. Past that, adopting it records
        /// silence for the whole press: the level meter stays flat, the user
        /// speaks into a recording that will transcribe nothing, and the failure
        /// is attributed to the wrong thing.
        fn is_usable(&self, grace: Duration) -> bool {
            self.unusable_reason(grace).is_none()
        }

        /// Why this stream may not be handed to a press, or `None` when it may.
        ///
        /// Split out from `is_usable` so the rejection can be logged with the
        /// real cause. A bare `false` was logged as "silent past the staleness
        /// window" even when the cause was a device the host had already
        /// declared gone, which sent more than one reader hunting the wrong
        /// fault in the diagnostics export.
        fn unusable_reason(&self, grace: Duration) -> Option<&'static str> {
            // A stream the host declared dead is never usable, however recently
            // it delivered. It can still look perfect from the outside — the
            // object exists, the origin is young, the last block was a moment
            // ago — and the next press would adopt it and record silence for the
            // whole dictation.
            if let Some(fault) = self.sink.fault_token() {
                return Some(fault);
            }
            if self.has_delivered() {
                return if self.is_silent_for(STALE_WARM_SILENCE) {
                    Some("silent past the staleness window")
                } else {
                    None
                };
            }
            if self.sink.age_of_stream() < grace {
                None
            } else {
                Some("no block since it opened")
            }
        }
    }

    impl Drop for LocalRecordingManager {
        fn drop(&mut self) {
            let recording = self
                .inner
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            if let Some(recording) = recording {
                if let Some(sink) = &recording.sink {
                    sink.stop_recording(None);
                }
                recording.release(self);
            }
            self.close_warm();
            if let Some(stream) = self.unresolved_stream.get_mut().take() {
                std::mem::forget(stream);
            }
        }
    }

    impl Default for LocalRecordingManager {
        fn default() -> Self {
            Self::new()
        }
    }

    impl LocalRecordingManager {
        /// A recording manager with no active recording, preferred input, or
        /// cached device.
        pub fn new() -> Self {
            Self::new_with_shared_generations(
                Arc::new(AtomicU64::new(0)),
                Arc::new(AtomicU64::new(0)),
            )
        }

        /// A recording manager that shares its policy-generation and
        /// resume-recovery atomics with the caller. The caller keeps a
        /// reference to each so the stop path and the voice worker can read
        /// them without dispatching through the worker, which would block on a
        /// stalled thread.
        pub fn new_with_shared_generations(
            linger_policy_generation: Arc<AtomicU64>,
            resume_recoveries: Arc<AtomicU64>,
        ) -> Self {
            Self {
                inner: Mutex::new(None),
                preferred_input_name: Arc::new(Mutex::new(None)),
                last_successful_device: Arc::new(Mutex::new(None)),
                selection_generation: AtomicU64::new(0),
                warm: Mutex::new(None),
                linger_deadline: std::cell::Cell::new(None),
                unresolved_stream: std::cell::RefCell::new(None),
                release_blocked: std::cell::Cell::new(false),
                linger_generation: Arc::new(AtomicU64::new(0)),
                // Zero: opening the device on every press is the only policy
                // that shows no microphone indicator between dictations, so it
                // is the one that needs no consent.
                linger_ms: Arc::new(AtomicU64::new(0)),
                linger_policy_generation,
                preroll_micros: Arc::new(AtomicU64::new(500_000)),
                warm_open_gate: Arc::new(Mutex::new(())),
                warm_open_attempts: Arc::new(std::sync::atomic::AtomicU64::new(0)),
                preroll: Arc::new(Mutex::new(Preroll::new(0))),
                last_startup: Mutex::new(None),
                audio_tap: Arc::new(Mutex::new(None)),
                wake_seed: Mutex::new(None),
                sink_generation: std::cell::Cell::new(0),
                resume_recoveries,
            }
        }

        fn audio_tap(&self) -> Option<crate::platform::AudioTap> {
            self.audio_tap.lock().ok().and_then(|guard| guard.clone())
        }

        fn next_sink_generation(&self) -> u64 {
            let next = self.sink_generation.get().wrapping_add(1);
            self.sink_generation.set(next);
            next
        }

        fn set_wake_seed(&self, origin: u64, sample_rate: u32, generation: u64, samples: Vec<f32>) {
            self.store_wake_seed(
                origin,
                sample_rate,
                generation,
                samples,
                self.capture_label_for_generation(generation),
            );
        }

        fn store_wake_seed(
            &self,
            origin: u64,
            sample_rate: u32,
            generation: u64,
            samples: Vec<f32>,
            device_label: Option<String>,
        ) {
            if let Ok(mut slot) = self.wake_seed.lock() {
                *slot = Some(WakeSeed {
                    origin,
                    sample_rate,
                    generation,
                    samples,
                    device_label,
                });
            }
        }

        /// The device label of the sink that produced `generation`.
        ///
        /// The seed must carry the label of the stream it came from. The
        /// detection ring is rebuilt only after the worker ingests a block from
        /// a new stream, so the label read at store time can already belong to a
        /// different device. A generation with no live stream yields no label,
        /// and a cold reopen then drops the seed instead of prepending another
        /// device's audio.
        fn capture_label_for_generation(&self, generation: u64) -> Option<String> {
            let active = self.inner.lock().ok().and_then(|guard| {
                guard.as_ref().and_then(|recording| {
                    recording
                        .sink
                        .as_ref()
                        .map(|sink| (sink.generation(), Some(recording.device_label.clone())))
                })
            });
            let warm = self.warm.lock().ok().and_then(|guard| {
                guard
                    .as_ref()
                    .map(|warm| (warm.sink.generation(), Some(warm.device_label.clone())))
            });
            seed_label_for_generation(active, warm, generation)
        }

        fn clear_wake_seed(&self) {
            if let Ok(mut slot) = self.wake_seed.lock() {
                *slot = None;
            }
        }

        /// Takes the seed only when it came from `generation`. A sink replaced at
        /// the same rate would otherwise join the old stream's audio to the new
        /// one, so a mismatched seed is dropped.
        fn take_wake_seed(&self, generation: u64) -> Option<(u64, u32, Vec<f32>)> {
            let mut slot = self.wake_seed.lock().ok()?;
            if slot
                .as_ref()
                .is_some_and(|seed| seed.generation != generation)
            {
                log::warn!("dropping a wake seed captured on a different capture stream");
                *slot = None;
                return None;
            }
            slot.take()
                .map(|seed| (seed.origin, seed.sample_rate, seed.samples))
        }

        /// Takes the wake seed for a cold reopen. A cold reopen builds a new
        /// sink with a new generation, so a generation guard would drop the seed
        /// and lose the speech between the wake phrase and the device open. The
        /// seed is carried only when the reopen lands on the same device, so a
        /// USB microphone that disconnected cannot prepend its audio to the
        /// built-in microphone that replaced it. The samples are resampled to
        /// the rate the new sink opened at. The warm path keeps the stricter
        /// `take_wake_seed`, because it reuses the very stream the seed was
        /// captured on and a different generation there means the stream was
        /// replaced under it.
        fn take_cold_wake_seed(
            &self,
            sample_rate: u32,
            device_label: &str,
        ) -> Option<ColdWakeSeed> {
            let mut slot = self.wake_seed.lock().ok()?;
            if slot
                .as_ref()
                .is_some_and(|seed| seed.device_label.as_deref() != Some(device_label))
            {
                log::warn!("dropping a wake seed captured on a different capture device");
                *slot = None;
                return None;
            }
            let seed = slot.take()?;
            // A seed is only stored with the capture rate of a live stream, and
            // the capture timeline rejects a zero rate, so zero here is a bug.
            debug_assert!(
                seed.sample_rate != 0,
                "a wake seed must carry a capture rate"
            );
            let samples = if seed.sample_rate == sample_rate {
                seed.samples
            } else {
                crate::voice_activation::resample::resample_band_limited(
                    &seed.samples,
                    seed.sample_rate,
                    sample_rate,
                )
            };
            // The origin is a position in the stream the seed came from. A
            // reopen at a different rate reads it against the new stream's
            // counters, so it has to be expressed in the new rate.
            let origin = crate::voice_activation::resample::scale_sample_position(
                seed.origin,
                seed.sample_rate,
                sample_rate,
            );
            Some(ColdWakeSeed {
                origin,
                samples,
                source_rate: seed.sample_rate,
            })
        }

        /// Remembers the host and disambiguated label of a device that just
        /// started recording successfully, so the next start can try it first.
        fn cache_successful_device(
            &self,
            host_id: HostId,
            device_label: String,
            preference: Option<&str>,
        ) {
            self.cache_device(host_id, device_label, preference, None);
        }

        fn cache_device(
            &self,
            host_id: HostId,
            device_label: String,
            preference: Option<&str>,
            prepared_generation: Option<u64>,
        ) {
            if let Ok(mut guard) = self.last_successful_device.lock() {
                if let Some(generation) = prepared_generation {
                    if self.selection_generation.load(Ordering::SeqCst) != generation {
                        return;
                    }
                } else {
                    // A successful start takes precedence over an in-flight probe.
                    self.selection_generation.fetch_add(1, Ordering::SeqCst);
                }
                *guard = Some(CachedDeviceInfo {
                    host_id,
                    confirmed: prepared_generation.is_none(),
                    preference: preference.map(str::to_owned),
                    device_label,
                });
            }
        }

        /// The window a warmed stream should live for after this stop.
        ///
        /// `None` means no timer: either the user asked for an always-ready
        /// microphone, or nothing is keeping the device open at all.
        fn finite_linger(millis: u64) -> Option<Duration> {
            match millis {
                0 | WARM_FOREVER_MS => None,
                millis => Some(Duration::from_millis(millis)),
            }
        }

        /// Whether a stopping recording should leave its stream open.
        /// The pre-roll the settings ask for, as a duration.
        fn preroll_requested(&self) -> Duration {
            Duration::from_micros(self.preroll_micros.load(Ordering::SeqCst))
        }

        fn hold_after_stop(&self) -> bool {
            self.linger_millis() > 0
        }

        /// Sets how long the device stays open after a recording, and closes a
        /// stream that the new policy no longer covers.
        ///
        /// Zero means every press opens the device, which is the default and the
        /// only policy with no microphone indicator between dictations. A stream
        /// that is already open is closed, because under this policy nothing
        /// should be open between dictations.
        ///
        /// The hold path wants the first half and not the second: setting the
        /// policy with a zero while a stream is held closed the stream, which is
        /// how the hold got undone by the default value. Everything that only
        /// needs the policy stored calls `set_linger_policy`.
        pub fn set_linger(&self, linger: Duration) {
            self.set_linger_policy(linger);
            if self.linger_millis() == 0 {
                self.cancel_linger();
                self.close_warm();
            } else {
                // Arm or refresh a deadline for finite values when a stream
                // is held, so the retained stream closes at the saved window
                // rather than staying open with a finite policy and no expiry.
                // A different finite value while held must update the existing
                // deadline, otherwise the stream closes at the old window.
                let has_held = self.warm.lock().ok().is_some_and(|guard| guard.is_some());
                if has_held {
                    let generation = self.linger_generation.load(Ordering::SeqCst);
                    match Self::finite_linger(self.linger_millis()) {
                        Some(deadline_duration) => {
                            if let Some(deadline) = Instant::now().checked_add(deadline_duration) {
                                self.linger_deadline.set(Some((deadline, generation)));
                            }
                        }
                        None => self.linger_deadline.set(None),
                    }
                }
            }
        }

        /// Stores the hold policy without closing anything.
        ///
        /// A stream that is already open keeps running: whether it should have
        /// been closed is a question this call does not answer, and the one
        /// caller that knows is the one closing it.
        pub fn set_linger_policy(&self, linger: Duration) {
            let millis = linger.as_millis().min(u128::from(u64::MAX)) as u64;
            self.linger_ms.store(millis, Ordering::SeqCst);
            self.linger_policy_generation.fetch_add(1, Ordering::SeqCst);
        }

        /// Applies a policy snapshot only if no newer policy change has landed.
        ///
        /// A stop that reads the persisted preference concurrently with the
        /// native stop captures a generation. By the time the worker applies
        /// the snapshot, a newer `set_microphone_linger` may have changed the
        /// policy. This rejects the stale write instead of overwriting the
        /// newer value.
        pub fn apply_linger_if_current(&self, linger: Duration, expected: u64) {
            if self.linger_policy_generation.load(Ordering::SeqCst) == expected {
                self.set_linger(linger);
            }
        }

        /// The hold policy in milliseconds, as stored.
        pub fn linger_millis(&self) -> u64 {
            self.linger_ms.load(Ordering::SeqCst)
        }

        /// Applies a hold to a stream that is already open.
        ///
        /// Deliberately not [`set_linger`]: a zero there closes the stream, and a
        /// caller that has just opened one would close it and then wait for an
        /// open that is no longer held. The stream is already running when this
        /// is called; this only says it must not stop.
        ///
        /// This is the whole of turning keep-ready on. Going through
        /// `set_linger` first closed the stream the previous policy had left
        /// warm, reopened it, and paid the cold start the feature exists to
        /// remove, on the switch that asks for the opposite.
        pub fn promote_to_hold(&self) {
            // Refresh publishes its generation under this lock. Do not let it
            // publish between cancellation and the permanent policy store, or
            // it can reserve a fresh finite timer that the promotion never cancels.
            let _slot = self.warm.lock().unwrap_or_else(PoisonError::into_inner);
            self.cancel_linger();
            self.set_linger_policy(Duration::from_millis(WARM_FOREVER_MS));
        }

        /// Sets how much audio from before a press to keep, and resizes the ring
        /// an already-held stream is collecting into.
        pub fn set_preroll(&self, preroll: Duration) {
            let micros = preroll.as_micros().min(u128::from(u64::MAX)) as u64;
            self.preroll_micros.store(micros, Ordering::SeqCst);
            let warm_rate = self
                .warm
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|warm| warm.sample_rate));
            // A recording collects into the same ring while the warm slot is
            // empty. Preserve that tail when the setting changes mid-take.
            let capacity = warm_rate
                .or_else(|| self.current_sample_rate())
                .map_or(0, |rate| warm_ring_capacity(preroll, rate));
            if let Ok(mut ring) = self.preroll.lock() {
                ring.resize(capacity);
            }
        }

        /// Whether a held stream could actually serve a press.
        ///
        /// Stronger than `has_warm_stream`, which only says an object exists.
        /// The health of the stream the tap is attached to.
        ///
        /// A recording's sink wins over the warm one because that is the stream
        /// the tap delivers from while a take is recording.
        fn current_capture_health(&self) -> crate::platform::CaptureHealth {
            if let Ok(inner) = self.inner.lock() {
                if let Some(sink) = inner.as_ref().and_then(|recording| recording.sink.as_ref()) {
                    return sink.capture_health();
                }
            }
            if let Ok(warm) = self.warm.lock() {
                if let Some(warm) = warm.as_ref() {
                    return warm.sink.capture_health();
                }
            }
            crate::platform::CaptureHealth::Absent
        }

        pub fn warm_is_usable(&self) -> bool {
            self.warm
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|warm| warm.is_usable(WARM_READY_GRACE)))
                .unwrap_or(false)
        }

        /// Whether a warm stream is currently held.
        pub fn has_warm_stream(&self) -> bool {
            match self.warm.lock() {
                Ok(guard) => guard.is_some(),
                Err(poisoned) => poisoned.into_inner().is_some(),
            }
        }

        /// Closes the held stream and stops holding it.
        ///
        /// This is the "release the device now" action, not "stop keeping it
        /// open after a recording". The post-recording window is a separate
        /// preference and the stream is closing, so a window left in place would
        /// have nothing to apply to: the policy is returned to zero here.
        ///
        /// The preference itself is never touched; only this process's copy of
        /// it. Nothing here writes to the user's settings, so releasing the
        /// device cannot turn a setting off permanently.
        ///
        /// **Zeroing the policy is why the caller has to put the window back.**
        /// This function used to say the front end "restates the user's window
        /// when it next mounts", and that was true only by accident: the effect
        /// that pushes the window skips while the hold is on, so a release for
        /// any reason other than turning keep-ready off left the user's window at
        /// zero for the rest of the session. `MicrophoneReadinessSideEffects`
        /// restores it from `release`'s continuation now, and only when nothing
        /// has opened since. Anything that calls `release_hold` directly is
        /// responsible for the same restore.
        pub fn release_hold(&self) {
            self.set_linger_policy(Duration::ZERO);
            self.close_warm();
        }

        pub fn close_warm(&self) {
            self.close_matching_warm(None);
        }

        fn close_matching_warm(&self, expected: Option<&Arc<StreamSink>>) -> Option<u64> {
            let (warm, generation) = {
                let mut guard = self.warm.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(expected) = expected {
                    if !guard
                        .as_ref()
                        .is_some_and(|warm| Arc::ptr_eq(&warm.sink, expected))
                    {
                        return None;
                    }
                }
                let generation = self.advance_linger_generation();
                if let Some(warm) = guard.as_ref() {
                    // Release can fail and retain the stream. Detach the callback first.
                    warm.sink.stop_recording(None);
                }
                if let Ok(mut ring) = self.preroll.lock() {
                    ring.clear();
                }
                (guard.take(), generation)
            };
            if let Some(warm) = warm {
                log::info!("closing warm capture stream on '{}'", warm.device_label);
                self.retire_stream(warm.stream);
            }
            Some(generation)
        }

        /// Arranges for the warm stream to be closed after `linger`, unless
        /// something renews the hold in the meantime.
        ///
        /// This is the "stay ready for a moment after a dictation" policy. It
        /// uses the same warm slot as the explicit preference, so a user who
        /// turned that preference on cannot have their stream closed by a timer
        /// the policy only meant for the opt-out case: the preference stops
        /// calling this at all.
        pub fn linger_then_close(&self, linger: Duration) {
            self.schedule_linger_close(linger, self.advance_linger_generation());
        }

        fn current_linger_deadline(&self) -> Option<Instant> {
            let generation = self.linger_generation.load(Ordering::SeqCst);
            self.linger_deadline
                .get()
                .filter(|(_, owner)| *owner == generation)
                .map(|(deadline, _)| deadline)
        }

        fn retire_stream(&self, mut stream: Stream) -> bool {
            let (released, failed) = release_stream(&mut stream);
            if !released {
                self.release_blocked.set(true);
                if let Some(previous) = self.unresolved_stream.replace(Some(stream)) {
                    std::mem::forget(previous);
                }
            }
            failed
        }

        fn discard_unreleased_stream(&self) -> Result<bool, RecordingError> {
            if capture_cleanup_uncertain() {
                self.check_release()?;
            }
            let retained = self.unresolved_stream.borrow_mut().take();
            let Some(retained) = retained else {
                return Ok(false);
            };
            self.release_blocked.set(false);
            self.retire_stream(retained);
            self.check_release()?;
            Ok(true)
        }

        fn note_start_error(&self, error: &RecordingError) {
            if matches!(error, RecordingError::ReleaseUncertain(_)) {
                self.release_blocked.set(true);
            }
        }

        fn release_pending(&self) -> bool {
            self.release_blocked.get() || capture_cleanup_uncertain()
        }

        fn check_release(&self) -> Result<(), RecordingError> {
            if capture_cleanup_uncertain() {
                let message =
                    "ALSA input release cannot be confirmed; restart MausVoice to record again";
                log::error!("{message}");
                return Err(RecordingError::ReleaseUncertain(message.into()));
            }
            // A retained driver can still be retried; the ALSA latch above requires restart.
            if self.release_blocked.get() {
                return Err(RecordingError::ReleaseUncertain(
                    "previous input release is unconfirmed".into(),
                ));
            }
            Ok(())
        }

        fn schedule_linger_close(&self, linger: Duration, generation: u64) {
            self.linger_deadline.set(
                Instant::now()
                    .checked_add(linger)
                    .map(|deadline| (deadline, generation)),
            );
        }

        fn expire_linger(&self) {
            if let Some((deadline, generation)) = self.linger_deadline.get() {
                if Instant::now() >= deadline {
                    self.linger_deadline.set(None);
                    if self.linger_generation.load(Ordering::SeqCst) == generation {
                        // `close_matching_warm` advances the generation and
                        // returns the value it advanced to, so the retry uses
                        // the generation that actually closed the stream rather
                        // than a separate load that could race a concurrent
                        // advance.
                        let current = self
                            .close_matching_warm(None)
                            .unwrap_or_else(|| self.linger_generation.load(Ordering::SeqCst));
                        // A failed release retains the driver handle. Retry it
                        // periodically until it succeeds; the process-wide ALSA
                        // latch is not a handle and must not be retried.
                        if self.release_blocked.get() && !capture_cleanup_uncertain() {
                            let _ = self.discard_unreleased_stream();
                            if self.release_blocked.get() && !capture_cleanup_uncertain() {
                                self.schedule_linger_close(Duration::from_secs(1), current);
                            }
                        }
                    }
                }
            }
        }

        /// Cancels a pending linger close, so the stream the user asked to keep
        /// stays open past it.
        pub fn cancel_linger(&self) {
            self.advance_linger_generation();
            self.linger_deadline.set(None);
        }

        fn advance_linger_generation(&self) -> u64 {
            self.linger_generation
                .fetch_add(1, Ordering::SeqCst)
                .wrapping_add(1)
        }

        fn refresh_can_reopen(&self, generation: u64) -> bool {
            self.linger_millis() > 0 && self.linger_generation.load(Ordering::SeqCst) == generation
        }

        /// Tries to start recording on the previously successful device.
        ///
        /// Returns `None` when there is no cached device, it no longer
        /// resolves, it does not match the preferred device, or the stream
        /// cannot be started on it.
        fn try_cached_device(
            &self,
            level_emitter: Option<Arc<LevelEmitter>>,
            chunk_emitter: Option<Arc<ChunkEmitter>>,
            preferred_normalized: Option<&str>,
            hold_after_stop: bool,
            keep_from_sample: Option<u64>,
            trace: &mut AudioStartupTrace,
        ) -> Option<(ActiveRecording, HostId, String)> {
            let cached = {
                let guard = self.last_successful_device.lock().ok()?;
                guard.clone()
            }?;

            let host = cpal::host_from_id(cached.host_id).ok()?;

            let device = find_device_by_label(&host, &cached.device_label);
            if let Some(reason) =
                cached_device_rejection(Some(&cached), preferred_normalized, device.is_some())
            {
                // Falling through, not failing: the slow path scores every
                // device afresh, so a microphone that moved ports, or a headset
                // that replaced it, still records this press.
                log::info!(
                    "not using cached device '{}' ({reason}); scoring devices instead",
                    cached.device_label
                );
                return None;
            }
            let device = device?;

            let result = try_start_on_device(
                &device,
                Some(&cached.device_label),
                level_emitter,
                chunk_emitter,
                HoldPlan {
                    hold_after_stop,
                    preroll: self.preroll_requested(),
                    ring: &self.preroll,
                    manager: self,
                    keep_from_sample,
                },
                trace,
            );

            match result {
                Ok(active) => {
                    log::info!(
                        "using cached device '{}' via host {:?}",
                        cached.device_label,
                        cached.host_id
                    );
                    Some((active, cached.host_id, cached.device_label))
                }
                Err(err) => {
                    self.note_start_error(&err);
                    log::warn!("cached device '{}' failed: {err}", cached.device_label);
                    None
                }
            }
        }

        fn guard(&self) -> Result<MutexGuard<'_, Option<ActiveRecording>>, RecordingError> {
            self.inner
                .lock()
                .map_err(|_| RecordingError::AlreadyRecording)
        }

        /// Starts a recording, reusing a held stream when one is available.
        ///
        /// The warm path is tried first and costs no device open at all: the
        /// stream is already running and the press only changes who receives
        /// the samples. A cold start pays for the open and, because it prepends
        /// nothing, cannot carry a previous stream's audio into this recording.
        fn start_recording(
            &self,
            level_callback: Option<LevelCallback>,
            chunk_callback: Option<ChunkCallback>,
        ) -> Result<(), RecordingError> {
            self.start_recording_with_trim(level_callback, chunk_callback, None)
        }

        fn start_recording_with_trim(
            &self,
            level_callback: Option<LevelCallback>,
            chunk_callback: Option<ChunkCallback>,
            keep_from_sample: Option<u64>,
        ) -> Result<(), RecordingError> {
            // A transient release failure must not block the next press
            // forever. Retry the retained handle first; the ALSA latch still
            // fails the check below and requires a restart.
            let _ = self.discard_unreleased_stream();
            self.check_release()?;
            let preferred_label = {
                let guard = match self.preferred_input_name.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.clone()
            };
            let preferred_trimmed = preferred_label
                .as_ref()
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            let preferred_normalized = preferred_trimmed
                .as_ref()
                .map(|value| value.to_ascii_lowercase());

            if self.guard()?.is_some() {
                return Err(RecordingError::AlreadyRecording);
            }

            let level_emitter = level_callback.map(LevelEmitter::new);
            let chunk_emitter = chunk_callback.map(ChunkEmitter::new);
            let mut trace = AudioStartupTrace::begin();
            trace.mark(AudioStartupStage::CommandEntered);

            // Read once, before either path: the hold policy decides what this
            // stream does when it stops, and reading it twice could see two
            // different answers if a preference lands mid-start.
            let hold_after_stop = self.hold_after_stop();

            // Everything from here to the publish below runs under
            // `warm_open_gate`, and never while `inner` is held. That single
            // rule is the whole deadlock fix, and it has to hold in both
            // directions:
            //
            // - holding `inner` while waiting for the gate deadlocks against
            //   `open_warm`, which takes the gate first;
            // - taking the gate and then *keeping* it across the publish stops a
            //   second press from slipping past the `inner` check above while
            //   this one is between that check and its publish, which would
            //   otherwise start two recordings and lose one of the streams.
            //
            // So the order is: check `inner`, release it, take the gate, adopt
            // or open, publish, release the gate.
            let gate = match self.warm_open_gate.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };

            // Warm path: the stream from the previous recording is still open
            // and running, so nothing waits on the device.
            if let Some(active) = self.adopt_warm_stream(
                level_emitter.clone(),
                chunk_emitter.clone(),
                preferred_normalized.as_deref(),
                keep_from_sample,
                &mut trace,
            ) {
                self.record_startup(trace, active.sink.as_ref());
                let mut guard = self.guard()?;
                if guard.is_some() {
                    // Unreachable while every press publishes under this gate:
                    // the check above and this publish are one critical
                    // section. Treated as a loss rather than an overwrite, so a
                    // future caller that breaks the contract leaks one stream
                    // instead of two recordings.
                    drop(guard);
                    drop(gate);
                    active.release(self);
                    return Err(RecordingError::AlreadyRecording);
                }
                // A boundary belongs to the take that set it. Clearing it only
                // once this start is accepted keeps a rejected start from
                // discarding the active take's pending stop.
                super::clear_pending_stop_boundary();
                *guard = Some(active);
                drop(guard);
                drop(gate);
                return Ok(());
            }
            drop(gate);
            self.check_release()?;

            // Re-acquired for the cold path: the device open below must not run
            // while another press is already doing one, and `inner` being
            // `Some` is what tells this press to stop. A second press that
            // arrives while this one is opening a device sees `None` here and
            // gets `AlreadyRecording` from the check that follows.
            let mut guard = self.guard()?;
            if guard.is_some() {
                return Err(RecordingError::AlreadyRecording);
            }

            // Cold path. A held stream that could not be used has already been
            // retired above, so this is the only device open in this press.
            //
            // Fast path: try the cached device first. Resolving the cached label
            // still enumerates the selected host's input devices, but it skips
            // candidate scoring and never iterates the other hosts.
            if let Some((active, host_id, device_name)) = self.try_cached_device(
                level_emitter.clone(),
                chunk_emitter.clone(),
                preferred_normalized.as_deref(),
                hold_after_stop,
                keep_from_sample,
                &mut trace,
            ) {
                self.cache_successful_device(host_id, device_name, preferred_normalized.as_deref());
                self.record_startup(trace, active.sink.as_ref());
                super::clear_pending_stop_boundary();
                *guard = Some(active);
                return Ok(());
            }

            self.check_release()?;

            // Slow path: full device enumeration, every host in turn. The first
            // host that yields a stream wins; a host that fails is logged and
            // skipped rather than ending the press.
            let hosts = ordered_host_ids();
            let trace_ref = &mut trace;
            match try_hosts(
                &hosts,
                |id| {
                    cpal::host_from_id(id)
                        .map_err(|err| RecordingError::StreamBuild(err.to_string()))
                },
                |host| {
                    start_recording_on_host(
                        host,
                        level_emitter.clone(),
                        chunk_emitter.clone(),
                        preferred_trimmed.as_deref(),
                        preferred_normalized.as_deref(),
                        HoldPlan {
                            hold_after_stop,
                            preroll: self.preroll_requested(),
                            ring: &self.preroll,
                            manager: self,
                            keep_from_sample,
                        },
                        trace_ref,
                    )
                },
            ) {
                Ok(((active, device_name), host_id)) => {
                    self.cache_successful_device(
                        host_id,
                        device_name,
                        preferred_normalized.as_deref(),
                    );
                    self.record_startup(trace, active.sink.as_ref());
                    super::clear_pending_stop_boundary();
                    *guard = Some(active);
                    Ok(())
                }
                Err(err) => {
                    self.note_start_error(&err);
                    Err(err)
                }
            }
        }

        /// Takes the held stream for a recording, or explains why it cannot.
        ///
        /// Returns `None` after retiring a stream that must not be reused, so
        /// the caller falls back to opening a device. Every rejection here is a
        /// stream that would have produced a wrong or empty recording.
        /// Takes the warm stream, if it can serve this press.
        ///
        /// The caller must hold `warm_open_gate` for the whole call, and must
        /// keep holding it until the resulting recording is published into
        /// `inner`. That is the contract that makes one gate do two jobs: it
        /// waits for an open that is already in flight, and it stops a second
        /// press from finding `inner` empty while this one is between its check
        /// and its publish.
        fn adopt_warm_stream(
            &self,
            level_emitter: Option<Arc<LevelEmitter>>,
            chunk_emitter: Option<Arc<ChunkEmitter>>,
            preferred_normalized: Option<&str>,
            keep_from_sample: Option<u64>,
            trace: &mut AudioStartupTrace,
        ) -> Option<ActiveRecording> {
            if keep_from_sample.is_none() {
                self.clear_wake_seed();
            }
            let mut warm_guard = match self.warm.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let warm = warm_guard.take()?;
            // This deadline belonged to the idle slot, not to the ring now
            // attached to the active take or to a later handoff.
            self.cancel_linger();

            // A stream can be running and delivering nothing: the device was
            // unplugged, the host stopped calling the callback after a sleep, or
            // the callback was never called at all. Reusing it would hand the
            // press a stream that never produces a sample, and the whole press
            // would record silence, so it is retired and the caller records
            // cold, which is slower and works.
            if let Some(reason) = warm.unusable_reason(WARM_READY_GRACE) {
                log::warn!(
                    "warm stream on '{}' cannot serve a press ({reason}); reopening cold",
                    warm.device_label
                );
                self.retire_unusable_warm(warm);
                return None;
            }

            if !warm.matches_preference(preferred_normalized) {
                log::info!(
                    "warm stream was opened for {:?} but {:?} is now preferred; reopening",
                    warm.preferred,
                    preferred_normalized
                );
                // The seed belongs to the rejected device, not the one this
                // press is about to open.
                self.clear_wake_seed();
                self.retire_unusable_warm(warm);
                return None;
            }

            let wake_seed = if keep_from_sample.is_some() {
                self.take_wake_seed(warm.sink.generation())
                    .and_then(|(origin, seed_rate, samples)| {
                        if seed_rate == warm.sample_rate {
                            Some((origin, samples))
                        } else {
                            log::warn!(
                                "dropping a wake seed captured at {seed_rate} Hz for a {} Hz warm start",
                                warm.sample_rate
                            );
                            None
                        }
                    })
            } else {
                None
            };

            trace.note_reused();
            trace.mark(AudioStartupStage::StreamReused);
            trace.mark(AudioStartupStage::StreamStarted);

            // The cold path names its device after the sink starts, and a resume
            // investigation reads that line to learn which microphone served the
            // press. A reused stream has to name it too, or the held path is the
            // one case with no device in the log.
            log::info!(
                "started on device '{}' on the held stream",
                warm.device_label
            );
            let (buffer, seed_len) = warm.sink.start_recording_trimmed(
                level_emitter,
                chunk_emitter,
                Some(Arc::clone(&self.preroll)),
                keep_from_sample,
                wake_seed,
                preroll_capacity(
                    Duration::from_micros(self.preroll_micros.load(Ordering::SeqCst)),
                    warm.sample_rate,
                ),
            );
            if seed_len != 0 {
                log::info!(
                    "warm start carried {seed_len} samples ({:.0} ms) captured before the press",
                    seed_len as f64 * 1000.0 / f64::from(warm.sample_rate.max(1))
                );
            }
            // The wake boundary is already in capture-rate samples on the
            // sink's timeline. The sink applies it before the seed reaches the
            // chunk callback, so a streaming consumer never receives the start
            // phrase, and the stored origin is the buffer's first kept sample.
            let buffer_origin = warm.sink.recording_origin();

            Some(ActiveRecording {
                stream: Some(warm.stream),
                sink: Some(warm.sink),
                preroll_after_stop: warm_ring(&self.preroll, self.hold_after_stop()),
                seed_samples: seed_len,
                buffer_origin,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(buffer),
                sample_rate: warm.sample_rate,
                device_label: warm.device_label,
                preferred: warm.preferred,
                channels: warm.channels,
            })
        }

        fn retire_unusable_warm(&self, warm: WarmStream) {
            // The old expiry no longer owns the slot, so discard the rejected
            // stream's seed here even if the cold device fails to open.
            warm.sink.stop_recording(None);
            self.preroll
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clear();
            self.retire_stream(warm.stream);
        }

        /// Publishes the startup stages and retains a timing-only signal for
        /// a first PCM block that arrives after the device call returns.
        fn record_startup(&self, trace: AudioStartupTrace, sink: Option<&Arc<StreamSink>>) {
            let first_pcm = sink.map(|sink| Arc::clone(&sink.first_pcm));
            let mut summary = trace.summary();
            summary.first_pcm = first_pcm.as_deref().and_then(FirstPcmSignal::elapsed);
            log::info!("{}", summary.log_line("audio-startup"));
            *self
                .last_startup
                .lock()
                .unwrap_or_else(PoisonError::into_inner) =
                Some(LatestStartup { summary, first_pcm });
        }

        /// Keep only the callback's one-shot timing cell, not the stream or its
        /// audio. A callback after start publication still reaches diagnostics.
        pub fn last_startup_summary(&self) -> Option<AudioStartupSummary> {
            let slot = self
                .last_startup
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let latest = slot.as_ref()?;
            let mut summary = latest.summary.clone();
            summary.first_pcm = latest
                .first_pcm
                .as_deref()
                .and_then(FirstPcmSignal::elapsed);
            Some(summary)
        }

        /// Opens and starts a capture stream for the current preference and
        /// holds it warm without recording.
        ///
        /// This is the "keep the microphone ready" action. It costs one device
        /// open, which is exactly the cost every later press stops paying. The OS
        /// shows its microphone indicator while this runs, which is why the user
        /// has to ask for it.
        pub fn open_warm(&self, preroll: Duration) -> Result<(), RecordingError> {
            self.open_warm_with_policy(preroll, None, false)
        }

        /// `strict_device` narrows the host's candidate list to the microphone
        /// the user chose. Resume recovery passes `true`, because reopening onto
        /// whichever device happens to open would move capture behind the user's
        /// back; every other caller passes `false` and keeps the ranked fallback.
        fn open_warm_with_policy(
            &self,
            preroll: Duration,
            refresh: Option<(u64, Option<Instant>)>,
            strict_device: bool,
        ) -> Result<(), RecordingError> {
            // Same retry as a press: a retained handle from a failed idle
            // release gets another chance before the check below.
            let _ = self.discard_unreleased_stream();
            self.check_release()?;
            // Lock order, and it is the only order: `warm_open_gate`, then
            // `warm`, then nothing. `inner` is never held alongside the gate.
            //
            // This function used to take the gate, then `warm`, then `inner`,
            // while `start_recording` took `inner` first and waited for the gate
            // inside `adopt_warm_stream`. Two threads doing that is a deadlock:
            // the press waits for a gate the open is holding while the open waits
            // for the `inner` lock the press is holding. Nothing in the tests
            // exercised it, because it needs both calls to overlap, which is
            // exactly what the front end does when it switches keep-ready on in
            // the breath of a press.
            //
            // So `inner` is read *before* the gate is taken, and the reading is
            // re-checked cheaply afterwards by the press itself: a press that
            // starts between the two simply opens its own device, and this holds
            // nothing that would stop it.
            //
            // A recording that is already running has the device, and the front
            // end asks for this in the same breath as it stops one, so the two
            // overlap. Opening a second stream on the same device mid-recording
            // either fails on the device or steals it from the press that is
            // still in flight. The stop path opens its own hold when it ends, so
            // declining here costs nothing and only avoids the collision.
            if self
                .inner
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(true)
            {
                log::debug!("a recording owns the device; not opening a warm stream over it");
                return Ok(());
            }

            // Serialises with a press, so the press reuses this open instead of
            // racing it onto the same device. Taken last, and held for the whole
            // device open so a concurrent press waits for it rather than opening
            // a competing stream.
            let _gate = match self.warm_open_gate.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };

            // Re-read `inner` now that the gate is held, and this is not
            // redundant with the check above.
            //
            // The check above happens before the gate, which is necessary for
            // the lock order (see the comment there) but means it is answered by
            // a different moment than the one that matters. A press can start in
            // the window between that check and this one: `start_recording`
            // takes `inner` and then waits for this gate, so the press is
            // *inside* that window by construction whenever the two overlap.
            // Without this second read the sequence is:
            //
            //   1. `open_warm` reads `inner` as empty.
            //   2. A press takes `inner` and blocks on the gate.
            //   3. `open_warm` takes the gate and opens a capture device.
            //   4. `open_warm` stores the stream in `warm` and releases the gate.
            //   5. The press resumes, finds a warm stream, and adopts it.
            //
            // Step 3 is a second stream opened on the device the press is about
            // to capture from. On a device that allows it, two captures run and
            // the system captures the microphone twice; on one that does not, the
            // open fails and the press pays a device-open it did not need. Either
            // way the press has already started, and this function is holding a
            // stream nothing is recording from.
            //
            // Declining here is the same trade the earlier check makes: the
            // press opens its own device, and the stop path opens the hold when
            // it ends.
            if self
                .inner
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(true)
            {
                log::debug!(
                    "a recording started while waiting for the warm open gate; not opening a warm stream over it"
                );
                return Ok(());
            }

            let stale = self.warm.lock().ok().and_then(|slot| {
                slot.as_ref()
                    .filter(|warm| !warm.is_usable(WARM_READY_GRACE))
                    .map(|warm| Arc::clone(&warm.sink))
            });
            if let Some(sink) = stale {
                self.close_matching_warm(Some(&sink));
                self.check_release()?;
            }

            let generation = {
                let mut warm_guard = match self.warm.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                // A refresh must not reopen a stream after an intervening release.
                if refresh.is_some_and(|(generation, deadline)| {
                    !self.refresh_can_reopen(generation)
                        || deadline.is_some_and(|deadline| deadline <= Instant::now())
                }) {
                    return Ok(());
                }
                if warm_guard.is_some() {
                    log::debug!("warm stream already open; nothing to do");
                    return Ok(());
                }

                let preferred_label = {
                    let guard = match self.preferred_input_name.lock() {
                        Ok(guard) => guard,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.clone()
                };
                let preferred_trimmed = preferred_label
                    .as_ref()
                    .map(|value| value.trim())
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);

                // Past every guard, so this counts real device opens rather than
                // declined requests. See the field's own comment.
                self.warm_open_attempts
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                // The ring is left empty until the successful stream tells us the
                // real rate; `open_warm_stream` sizes it.
                let warm =
                    self.open_warm_stream(preferred_trimmed.clone(), preroll, strict_device)?;
                if let Ok(mut ring) = self.preroll.lock() {
                    ring.cap = warm_ring_capacity(preroll, warm.sample_rate);
                    ring.clear();
                }
                // Any timer armed before this stream existed is now stale, and it has
                // to learn that before the stream becomes visible here. A linger
                // armed for a previous stream wakes up, checks its generation and
                // finds it current, and would take *this* stream: the user's hold
                // disappears seconds after the switch that asked for it. The bump is
                // inside the lock the timer takes, so the two orderings are the only
                // two possible ones, and both are safe: either the timer ran first
                // and closed the stream it was armed for (there was one in the slot,
                // since this open returns early when there is), or it runs after this
                // and sees a stale generation.
                let generation = self.advance_linger_generation();
                *warm_guard = Some(warm);
                generation
            };
            if let Some((_, Some(deadline))) = refresh {
                self.linger_deadline.set(Some((deadline, generation)));
                self.expire_linger();
            }
            Ok(())
        }

        /// Resolves the device a press would use, without opening a stream.
        ///
        /// The device enumeration and scoring are a real part of the cold start
        /// cost, and they can be done ahead of the press with no microphone
        /// indicator, because nothing captures. Doing them here primes the cache
        /// that `try_cached_device` reads, so the press skips the scoring.
        fn prepare_device(&self, preferred: Option<&str>) -> Result<String, RecordingError> {
            self.check_release()?;
            let preferred = preferred
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_ascii_lowercase);
            // Device discovery can block the owner thread past its finite deadline.
            if self.current_linger_deadline().is_some() {
                let prepared = self.warm.lock().ok().and_then(|warm| {
                    warm.as_ref()
                        .filter(|warm| {
                            warm.matches_preference(preferred.as_deref())
                                && warm.unusable_reason(WARM_READY_GRACE).is_none()
                        })
                        .map(|warm| warm.device_label.clone())
                });
                if let Some(label) = prepared {
                    return Ok(label);
                }
                self.close_warm();
                self.check_release()?;
            }
            let cached = self
                .last_successful_device
                .lock()
                .ok()
                .and_then(|cache| cache.clone());
            if let Some(cached) = cached.filter(|device| {
                device.confirmed && device.preference.as_deref() == preferred.as_deref()
            }) {
                if cpal::host_from_id(cached.host_id)
                    .ok()
                    .and_then(|host| find_device_by_label(&host, &cached.device_label))
                    .is_some()
                {
                    return Ok(cached.device_label);
                }
            }
            let generation = self.selection_generation.fetch_add(1, Ordering::SeqCst) + 1;
            let (label, host_id) = self.resolve_preferred_device(preferred.as_deref())?;
            // A delayed preparation cannot change the held stream or make a
            // press with a different preference use this device.
            self.cache_device(
                host_id,
                label.clone(),
                preferred.as_deref(),
                Some(generation),
            );
            log::debug!("prepared '{label}' for the next press");
            Ok(label)
        }

        fn resolve_preferred_device(
            &self,
            preferred: Option<&str>,
        ) -> Result<(String, HostId), RecordingError> {
            let hosts = ordered_host_ids();
            try_hosts(
                &hosts,
                |id| {
                    cpal::host_from_id(id)
                        .map_err(|err| RecordingError::StreamBuild(err.to_string()))
                },
                |host| {
                    let candidates = ranked_input_candidates(host, preferred);
                    // A host with no input device is not a failure of this
                    // function; it just cannot answer. Reported as the error the
                    // cross-host loop already skips, so the next host is tried.
                    candidates
                        .into_iter()
                        .next()
                        .map(|best| best.label)
                        .ok_or(RecordingError::InputDeviceUnavailable)
                },
            )
        }

        /// Reopens the held stream if the device set changed underneath it.
        ///
        /// Devices appear and disappear while the app runs: a headset connects,
        /// a USB interface is plugged in. A held stream cannot follow that,
        /// because a stream is bound to the device it was built on, so the
        /// honest answer is to close it and open the newly best device. Called
        /// when the window is focused, not on a timer.
        pub fn refresh_warm_device(&self) {
            // A recording is using its own stream, and that stream is not in the
            // warm slot, so the checks below would see nothing and return. The
            // guard is explicit anyway, because the close path in this function
            // would otherwise be one refactor away from shutting a live
            // microphone mid-recording.
            if self
                .inner
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(true)
            {
                log::debug!("a recording owns the device; not refreshing it");
                return;
            }
            let current = self.warm.lock().ok().and_then(|guard| {
                guard
                    .as_ref()
                    .map(|warm| (warm.device_label.clone(), Arc::clone(&warm.sink)))
            });
            let Some((current, sink)) = current else {
                return;
            };

            // Do not dispatch potentially blocking host discovery while a finite
            // hold is live. A press can still validate/reuse it; idle expiry wins.
            if self.current_linger_deadline().is_some() {
                return;
            }

            let preferred = self
                .preferred_input_name
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .as_deref()
                .map(str::to_ascii_lowercase);
            let best = self
                .resolve_preferred_device(preferred.as_deref())
                .ok()
                .map(|(label, _)| label);
            match best {
                Some(best)
                    if normalized_name(&best) == normalized_name(&current)
                        && sink.fault_token().is_none() =>
                {
                    log::debug!("held device '{current}' is still the best; keeping it");
                }
                Some(best) => {
                    log::info!(
                        "held device '{current}' is no longer the best ('{best}'); reopening"
                    );
                    if let Err(err) =
                        self.reopen_warm_after_retire(&sink, ReopenReason::DeviceChange)
                    {
                        log::warn!("could not reopen the warm stream after a device change: {err}");
                    }
                }
                None => {
                    log::warn!("no usable device after a device change; releasing '{current}'");
                    if self.close_matching_warm(Some(&sink)).is_some() {
                        self.clear_device_cache();
                    }
                }
            }
        }

        /// Retires the held stream and opens a replacement under the current
        /// hold policy, on the user's preferred device.
        ///
        /// Returns what is held afterwards. A finite hold whose deadline has
        /// already passed is closed and left closed: the window the user asked for
        /// belonged to the stream that was retired, and reopening past it would
        /// light the microphone indicator for a hold that expired.
        fn reopen_warm_after_retire(
            &self,
            sink: &Arc<StreamSink>,
            reason: ReopenReason,
        ) -> Result<WarmReopen, String> {
            let preroll = Duration::from_micros(self.preroll_micros.load(Ordering::SeqCst));
            let deadline = self.current_linger_deadline();
            let Some(generation) = self.close_matching_warm(Some(sink)) else {
                // Another caller retired it first, so there is nothing of ours to
                // reopen and it owns whatever happens next.
                return Ok(WarmReopen::Released);
            };
            self.clear_device_cache();
            if self.linger_millis() != WARM_FOREVER_MS && deadline.is_none() {
                self.rearm_blocked_release();
                return Ok(WarmReopen::Released);
            }
            if let Err(error) = self.open_warm_with_policy(
                preroll,
                Some((generation, deadline)),
                reason.strict_device(),
            ) {
                self.rearm_blocked_release();
                return Err(error.to_string());
            }
            let Some(reopened) = self.held_warm_sink() else {
                self.rearm_blocked_release();
                return Ok(WarmReopen::Released);
            };
            if !reason.requires_delivery()
                || Self::warm_delivers_within(&reopened, WARM_READY_GRACE)
            {
                return Ok(WarmReopen::Reopened);
            }
            // A stream that opened but stays silent has not recovered the
            // microphone, and holding it would report a device as ready while a
            // press on it records nothing. The next press opens its own.
            self.close_matching_warm(Some(&reopened));
            self.rearm_blocked_release();
            Ok(WarmReopen::Silent)
        }

        /// Re-arms the idle retry for a release this path failed to complete.
        ///
        /// `retire_stream` keeps the handle and sets `release_blocked`, and the
        /// retry that clears it normally comes from the reopen or from the idle
        /// deadline. When the reopen is what failed, neither happens, and the
        /// microphone stays reserved past the hold the user asked for.
        fn rearm_blocked_release(&self) {
            if !self.release_blocked.get() || capture_cleanup_uncertain() {
                return;
            }
            let generation = self.linger_generation.load(Ordering::SeqCst);
            self.schedule_linger_close(Duration::from_secs(1), generation);
        }

        /// Puts the held capture stream back after the machine resumed.
        ///
        /// A stream that is still delivering is left alone. Two failures this
        /// exists to avoid: a resume that tears down a working device because a
        /// duplicate wake notification arrived, and a resume that reports a
        /// microphone as ready while its endpoint was invalidated and its
        /// callback stopped.
        pub fn recover_warm_after_resume(&self) -> crate::platform::AudioRecovery {
            use crate::platform::AudioRecovery;

            if self
                .inner
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(true)
            {
                return AudioRecovery::Recording;
            }
            let Some(sink) = self.held_warm_sink() else {
                return AudioRecovery::Idle;
            };
            let reason = match self.unusable_warm_reason(&sink) {
                Some(reason) => reason,
                None => {
                    if Self::warm_delivers_within(&sink, CAPTURE_RESUME_PROOF) {
                        self.resume_recoveries.fetch_add(1, Ordering::SeqCst);
                        return AudioRecovery::Healthy;
                    }
                    "no audio block arrived after resume"
                }
            };
            log::warn!("held capture stream cannot serve a press after resume ({reason})");
            let recovery = match self.reopen_warm_after_retire(&sink, ReopenReason::ResumeRecovery)
            {
                Ok(WarmReopen::Reopened) => AudioRecovery::Reopened { reason },
                Ok(WarmReopen::Silent) => AudioRecovery::Silent { reason },
                Ok(WarmReopen::Released) => AudioRecovery::Released { reason },
                Err(error) => AudioRecovery::Unavailable {
                    reason: format!("{reason}: {error}"),
                },
            };
            // `Released` is not proof: the replacement was retired and the hold
            // policy asked for no new stream, so nothing demonstrated a working
            // microphone. `Reopened` passed the delivery proof, and `Healthy`
            // already counted itself before returning.
            if matches!(&recovery, AudioRecovery::Reopened { .. }) {
                self.resume_recoveries.fetch_add(1, Ordering::SeqCst);
            }
            recovery
        }

        /// The sink of the stream currently held, if one is.
        fn held_warm_sink(&self) -> Option<Arc<StreamSink>> {
            let guard = match self.warm.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.as_ref().map(|warm| Arc::clone(&warm.sink))
        }

        /// Why the held stream cannot serve a press, for a sink the caller has
        /// already identified.
        ///
        /// The reason rather than a bare `false`, because "not ready" sent more
        /// than one reader hunting the wrong fault: an endpoint the host had
        /// already declared gone and a stream that went silent look identical
        /// from the outside. A sink that is no longer the held one answers
        /// `None`, because `reopen_warm_after_retire` scopes the retire to the
        /// exact stream and will do nothing for this one.
        fn unusable_warm_reason(&self, sink: &Arc<StreamSink>) -> Option<&'static str> {
            let guard = match self.warm.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let warm = guard.as_ref()?;
            if !Arc::ptr_eq(&warm.sink, sink) {
                return None;
            }
            warm.unusable_reason(WARM_READY_GRACE)
        }

        /// Whether the held stream delivered audio within `window`.
        ///
        /// Polled rather than sampled once, because the block that proves the
        /// device is alive arrives on the host's audio thread some tens of
        /// milliseconds from now. A paused or stopped sink delivers nothing by
        /// design, so it is not asked and counts as delivering.
        ///
        /// A sink that faulted while it was being polled does not count, because
        /// `deliver` records the fault before it counts the samples it accepted:
        /// a callback with a valid prefix and an invalid tail moves the counter
        /// and kills the stream in the same breath.
        fn warm_delivers_within(sink: &Arc<StreamSink>, window: Duration) -> bool {
            if sink.paused.load(Ordering::Acquire) || sink.stopped.load(Ordering::Acquire) {
                return true;
            }
            let before = sink.delivered_samples.load(Ordering::Acquire);
            let deadline = Instant::now() + window;
            loop {
                if sink.delivered_samples.load(Ordering::Acquire) != before {
                    return sink.fault_token().is_none();
                }
                if Instant::now() >= deadline {
                    return false;
                }
                std::thread::sleep(CAPTURE_RESUME_POLL);
            }
        }

        fn set_audio_tap(&self, tap: Option<crate::platform::AudioTap>) {
            if let Ok(mut guard) = self.audio_tap.lock() {
                (*guard).clone_from(&tap);
            }
            if let Ok(warm) = self.warm.lock() {
                if let Some(warm) = warm.as_ref() {
                    warm.sink.set_audio_tap(tap.clone());
                }
            }
            if let Ok(inner) = self.inner.lock() {
                if let Some(recording) = inner.as_ref() {
                    if let Some(sink) = recording.sink.as_ref() {
                        sink.set_audio_tap(tap);
                    }
                }
            }
        }

        /// One readable line describing the capture path.
        fn status_line(&self) -> String {
            let hold = self.linger_ms.load(Ordering::SeqCst);
            let policy = match hold {
                0 => "cold".to_string(),
                WARM_FOREVER_MS => "ready-forever".to_string(),
                millis => format!("linger-{millis}ms"),
            };
            let preroll = self.preroll.lock().map(|ring| ring.cap).unwrap_or(0);
            let requested_ms = self.preroll_micros.load(Ordering::SeqCst) / 1_000;
            let reused = self
                .last_startup_summary()
                .map(|summary| summary.reused)
                .map(|reused| if reused { "reused" } else { "opened" })
                .unwrap_or("none");
            // "ready" means a press would reuse a working stream, not that an
            // object exists. A stream that has delivered nothing since it opened
            // is not ready in any sense the user cares about, and reporting it as
            // ready is what made a dead device look like a working one in the
            // diagnostics export.
            let ready = self
                .warm
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|warm| warm.is_usable(WARM_READY_GRACE)))
                .unwrap_or(false);
            format!(
                "ready={ready} policy={policy} preroll_ms={requested_ms} preroll_samples={preroll} last_start={reused}",
            )
        }

        /// Opens a capture stream and leaves it collecting into the warm ring.
        ///
        /// Every host is tried in order, and the first that yields a stream
        /// wins. The trace is recorded so a pre-warm open is measured on the
        /// same clock as a press, which is the only way to say what the hold
        /// actually bought.
        fn open_warm_stream(
            &self,
            preferred_trimmed: Option<String>,
            preroll: Duration,
            strict_device: bool,
        ) -> Result<WarmStream, RecordingError> {
            let preferred_normalized = preferred_trimmed
                .as_ref()
                .map(|value| value.to_ascii_lowercase());
            let mut trace = AudioStartupTrace::begin();
            trace.mark(AudioStartupStage::CommandEntered);

            let trace_ref = &mut trace;
            let hosts = ordered_host_ids();
            let opened = try_hosts(
                &hosts,
                |id| {
                    cpal::host_from_id(id)
                        .map_err(|err| RecordingError::StreamBuild(err.to_string()))
                },
                |host| {
                    let result = warm_stream_on_host(
                        host,
                        preferred_trimmed.as_deref(),
                        preferred_normalized.as_deref(),
                        Arc::clone(&self.preroll),
                        WarmOpenRequest {
                            preroll,
                            strict_device,
                        },
                        trace_ref,
                        self,
                    );
                    if let Err(err) = &result {
                        // The message alone cannot distinguish a device another
                        // application is holding from one that was unplugged,
                        // and cpal 0.15 reports both as DeviceNotAvailable. The
                        // classification is logged with the raw text so the two
                        // cases can be told apart after the fact without
                        // reproducing them.
                        let reason =
                            crate::platform::mic_usage::classify_open_failure(&err.to_string());
                        log::warn!(
                            "this host did not yield a warm input device ({reason}): {err}",
                            reason = reason.as_str()
                        );
                    }
                    result
                },
            );
            match opened {
                Ok((warm, _host_id)) => {
                    self.record_startup(trace, Some(&warm.sink));
                    Ok(warm)
                }
                Err(err) => {
                    self.note_start_error(&err);
                    Err(err)
                }
            }
        }

        fn pause_recording(&self) -> Result<(), RecordingError> {
            let guard = self
                .inner
                .lock()
                .map_err(|_| RecordingError::NotRecording)?;
            let recording = guard.as_ref().ok_or(RecordingError::NotRecording)?;
            let stream = recording.stream_ref()?;
            #[cfg(target_os = "linux")]
            #[allow(unreachable_patterns)]
            let paused = match stream.as_inner() {
                cpal::platform::StreamInner::Alsa(input) if input.can_pause_input() => {
                    input.pause_input_and_drain()
                }
                _ => {
                    return Err(RecordingError::StreamPlay(
                        "The input device does not support pause".into(),
                    ))
                }
            };
            #[cfg(target_os = "windows")]
            #[allow(unreachable_patterns)]
            let paused = match stream.as_inner() {
                cpal::platform::StreamInner::Wasapi(input) => input.pause_input_and_drain(),
                _ => {
                    return Err(RecordingError::StreamPlay(
                        "The input device does not support pause".into(),
                    ))
                }
            };
            #[cfg(not(any(target_os = "linux", target_os = "windows")))]
            let paused = stream.pause();
            if let Some(sink) = &recording.sink {
                sink.set_paused(true);
                if paused.is_err() {
                    sink.record_fault("fatal");
                }
            }
            paused.map_err(|error| RecordingError::StreamPlay(error.to_string()))?;
            // Clear the ring while paused. Without this, resuming collects
            // pre-roll audio that belongs to the pause, and a stop-then-start
            // would prepend speech from before the user walked away.
            if let Some(preroll) = &recording.preroll_after_stop {
                if let Ok(mut ring) = preroll.lock() {
                    ring.clear();
                }
            }
            log::info!("capture stream paused");
            Ok(())
        }

        fn resume_recording(&self) -> Result<(), RecordingError> {
            let guard = self
                .inner
                .lock()
                .map_err(|_| RecordingError::NotRecording)?;
            let recording = guard.as_ref().ok_or(RecordingError::NotRecording)?;
            if recording
                .sink
                .as_ref()
                .is_some_and(|sink| sink.fault_token().is_some())
            {
                return Err(RecordingError::CaptureFailed);
            }
            if let Err(error) = recording.stream_ref()?.play() {
                if let Some(sink) = &recording.sink {
                    sink.record_fault("fatal");
                }
                return Err(RecordingError::StreamPlay(error.to_string()));
            }
            // The pause froze the emitters' throttle clocks as well as the
            // device. Restarting the press clock keeps the first-sample
            // measurement from reporting the whole paused interval.
            if let Some(sink) = &recording.sink {
                sink.set_paused(false);
                sink.restart_press_clock();
            }
            log::info!("capture stream resumed");
            Ok(())
        }

        fn ring_for_handoff(
            &self,
            rate: u32,
            linger_ms: u64,
            collected: Option<Arc<Mutex<Preroll>>>,
        ) -> Option<Arc<Mutex<Preroll>>> {
            if linger_ms == 0 {
                return None;
            }
            let already_collecting = collected.is_some();
            let ring = collected.unwrap_or_else(|| Arc::clone(&self.preroll));
            {
                let mut samples = ring.lock().unwrap_or_else(PoisonError::into_inner);
                if !already_collecting {
                    // Stop may enable hold after a cold start. No ring was
                    // collected by this take; do not hand old PCM to its successor.
                    samples.clear();
                }
                samples.resize(warm_ring_capacity(self.preroll_requested(), rate));
            }
            Some(ring)
        }

        fn stop_with_handoff(
            &self,
            linger_override: Option<Duration>,
            publish: impl FnOnce(RecordingResult),
        ) -> Result<bool, RecordingError> {
            // A stop (including abandoned-capture recovery) can override
            // this handoff without changing the policy for future starts.
            let mut linger_ms = linger_override.map_or_else(
                || self.linger_millis(),
                |linger| linger.as_millis().min(u128::from(u64::MAX)) as u64,
            );
            // The override was read from the committed preference before this
            // handoff ran. If keep-ready was turned off in between, the native
            // policy is already zero; an indefinite override must not reopen
            // the microphone with no timer. Finite races are bounded by the
            // native maximum, so only the indefinite case needs this check.
            if linger_ms == u64::MAX && self.linger_millis() != u64::MAX {
                linger_ms = self.linger_millis();
            }
            self.check_release()?;
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| RecordingError::NotRecording)?;
            let recording = guard.take().ok_or(RecordingError::NotRecording)?;
            let wall_duration = recording.start.elapsed();
            // Read before the sink is unsubscribed: both facts belong to this
            // recording, and the sink is handed to the warm slot below.
            let capture_fault = recording
                .sink
                .as_ref()
                .and_then(|sink| sink.fault_token())
                .map(str::to_string);
            // A pause is the user's own decision, so the time it consumed is not
            // time the capture failed to deliver. Without this subtraction every
            // paused dictation reads as a recording that died partway through,
            // which is precisely the signal the fault path exists to make
            // trustworthy.
            let paused_for = recording
                .sink
                .as_ref()
                .map(|sink| sink.paused_for())
                .unwrap_or_default();
            let expected_duration = wall_duration.saturating_sub(paused_for);

            // Unsubscribing before closing keeps the capture callback from
            // writing a sample into a recording that already returned.
            // Clone rather than take: the seal below clears the stop phrase from
            // this same ring, and it can only do that while the recording still
            // names it. Taking it here left the seal reading an empty field, so
            // the phrase stayed in the ring the warm stream keeps and the next
            // take prepended it to its transcript.
            let resumed_preroll = self.ring_for_handoff(
                recording.sample_rate,
                linger_ms,
                recording.preroll_after_stop.clone(),
            );
            let stop_outcome = recording
                .sink
                .as_ref()
                .map(|sink| sink.stop_recording(resumed_preroll.clone()))
                .unwrap_or(StopOutcome {
                    emitter: None,
                    was_paused: false,
                    preroll_total: None,
                });
            // The sink is the authority on whether the stream was paused, and it
            // has just cleared that flag. Reading `is_paused()` afterwards — the
            // original shape of this code — always answered "not paused", so a
            // stream stopped while paused went into the warm slot asleep and the
            // next press adopted a stream that delivered nothing until the
            // staleness window expired.
            let was_paused = stop_outcome.was_paused;
            // Read again now that the sink has stopped. The first read above is
            // followed by several lock acquisitions and the sink hand-off, which
            // is long enough for the host's error callback to report a dead
            // stream in between; that token was stored and then never read, so
            // the user got a truncated dictation with no notice.
            //
            // This narrows the window to the instructions between this read and
            // `reported_capture_fault` below. It does not close it: `record_fault`
            // runs on the host's error thread and takes no lock this path holds,
            // so there is no ordering to appeal to. Closing it properly would
            // mean the stop waiting for in-flight callbacks, which can block on an
            // audio thread the host has already wedged. A fault that still slips
            // past is the silent-death case `elapsed_gap_is_suspicious` logs.
            //
            // The first token wins, so a fault already seen above is kept.
            let capture_fault = recording
                .sink
                .as_ref()
                .and_then(|sink| sink.fault_token())
                .map(str::to_string)
                .or(capture_fault);
            let flushed_emitter = stop_outcome.emitter;
            if let Some(chunk_emitter) = flushed_emitter {
                chunk_emitter.flush();
            }

            let boundary = super::take_pending_stop_boundary(
                recording
                    .sink
                    .as_ref()
                    .map(|sink| sink.generation())
                    .unwrap_or(0),
            );
            let result = seal_capture_audio(&recording, capture_fault, expected_duration, boundary);
            // A voice stop trimmed the phrase from the take, and the same audio
            // was already copied into the ring the warm stream now feeds. Drop
            // only what came before the handoff so the post-stop PCM the next
            // press wants stays. A manual stop trims nothing and keeps its ring.
            if result.audio.trimmed_samples > 0 {
                let handoff = stop_outcome.preroll_total.or_else(|| {
                    recording
                        .preroll_after_stop
                        .as_ref()
                        .and_then(|ring| ring.lock().ok().map(|ring| ring.total()))
                });
                if let (Some(preroll), Some(handoff)) =
                    (recording.preroll_after_stop.as_ref(), handoff)
                {
                    if let Ok(mut ring) = preroll.lock() {
                        ring.clear_before(handoff);
                    }
                }
            }
            // Even a complete take can end on a faulted device; never offer
            // that stream to the next press.
            let hold = (resumed_preroll.is_some() && !result.capture_failed).then_some(linger_ms);
            publish(result);
            Ok(self.finish_stopped_stream(recording, hold, was_paused) || self.release_pending())
        }

        fn finish_stopped_stream(
            &self,
            recording: ActiveRecording,
            hold: Option<u64>,
            was_paused: bool,
        ) -> bool {
            let ActiveRecording {
                stream,
                sink,
                preferred,
                sample_rate,
                channels,
                device_label,
                ..
            } = recording;
            let Some(stream) = stream else { return false };
            let Some(sink) = sink else {
                return self.retire_stream(stream);
            };
            let Some(linger_ms) = hold else {
                sink.stop_recording(None);
                return self.retire_stream(stream);
            };
            // Stop already closed the pause interval, but the hardware must resume
            // before it can collect pre-roll for another press.
            if let Some(error) = was_paused.then(|| stream.play().err()).flatten() {
                log::warn!("could not resume a paused stream for the hold: {error}");
                sink.stop_recording(None);
                // A failed resume does not fail the take that already sealed.
                // Only an unconfirmed release keeps the pending signal.
                return self.retire_stream(stream);
            }
            let prior = self
                .warm
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .replace(WarmStream {
                    stream,
                    sink,
                    preferred,
                    sample_rate,
                    channels,
                    device_label,
                });
            let release_failed = prior.is_some_and(|prior| {
                prior.sink.stop_recording(None);
                self.retire_stream(prior.stream)
            });
            match Self::finite_linger(linger_ms) {
                Some(linger) => self.linger_then_close(linger),
                None => self.cancel_linger(),
            }
            release_failed
        }
    }

    fn seal_capture_audio(
        recording: &ActiveRecording,
        capture_fault: Option<String>,
        expected_duration: Duration,
        keep_to_sample: Option<u64>,
    ) -> RecordingResult {
        let sample_rate = recording.sample_rate;
        let seed_samples = recording.seed_samples;
        // A cold open seeds the buffer from another stream's tail, so this
        // sink's stop boundary counts from zero while the buffer's origin is
        // the old stream's. Rebase it so the trim indexes the buffer.
        // `KEEP_ALL` means "stop without trimming" and must never enter the
        // rebase: adding it to the buffer origin overflows. A real boundary is
        // expressed on the new sink's timeline, so it is rebased onto the buffer
        // by adding the seed length and the buffer origin.
        let keep_to_sample = match (keep_to_sample, recording.cold_seed) {
            (Some(KEEP_ALL), _) => None,
            (Some(keep_to), true) => {
                // A cold start delivers blocks in `Discard` before the recording
                // subscribes, and those advance the stream position, so the tap's
                // boundary counts them. Subtract the position of the first live
                // sample before adding the seed length.
                let discarded = recording
                    .sink
                    .as_ref()
                    .map_or(0, |sink| sink.recording_subscribed_at());
                let rebased = recording
                    .buffer_origin
                    .checked_add(seed_samples as u64)
                    .and_then(|origin| origin.checked_add(keep_to.saturating_sub(discarded)));
                if rebased.is_none() {
                    log::warn!("dropping a stop boundary that overflowed the cold-seed rebase");
                }
                rebased
            }
            _ => keep_to_sample,
        };
        let (mut samples, poisoned) =
            recording
                .buffer
                .as_ref()
                .map_or((Vec::new(), false), |buffer| match buffer.lock() {
                    Ok(mut samples) => (std::mem::take(&mut *samples), false),
                    Err(error) => (std::mem::take(&mut *error.into_inner()), true),
                });
        let nonfinite = !super::retain_finite_prefix(&mut samples);
        // Only the samples captured *after* the press count as this
        // recording's length. A warm start seeds the buffer with the
        // pre-roll, so counting every sample would credit the recording with
        // up to two seconds of audio from before it began, and that credit is
        // indistinguishable from a stream that died for the same span.
        let live_duration = captured_duration(samples.len(), seed_samples, sample_rate);
        let captured = live_duration.unwrap_or_default();

        // The token was read before the sink stopped and again after it, but
        // the host's error callback runs on a thread it chooses and on
        // Windows can still land after the last read. When the recording came
        // up short, that late fault is the difference between telling the
        // user their microphone stopped and handing them a short transcript
        // with no explanation, so the wait is paid here -- once, bounded, and
        // only in the case where it can change what they are told.
        let drained = match recording.sink.as_ref() {
            Some(sink) => drain_late_fault(sink, capture_fault, captured, expected_duration),
            None => capture_fault,
        };
        let capture_fault = reported_capture_fault(drained.clone(), captured, expected_duration);
        let seed_only = seed_only_capture(samples.len(), seed_samples, expected_duration);
        // A material shortfall with no host fault is still an incomplete
        // capture: the PCM is preserved, but the renderer must warn that most
        // of the dictation is missing. Ordinary jitter stays below the gap
        // check and produces no warning.
        let suspicious_gap = elapsed_gap_is_suspicious(captured, expected_duration);
        let capture_failed =
            poisoned || nonfinite || drained.is_some() || seed_only || suspicious_gap;

        // A capture that stopped early is logged with both figures. The
        // numbers are the whole value here: "the recording is 1.4 s long and
        // was open for 6.0 s" says the stream died at 1.4 s, which no single
        // duration can express.
        if let Some(fault) = capture_fault.as_deref() {
            log::warn!(
                "capture reported {fault} during the recording: captured {} ms of {} ms",
                captured.as_millis(),
                expected_duration.as_millis()
            );
        } else if elapsed_gap_is_suspicious(captured, expected_duration) {
            // The host said nothing, and the recording is materially shorter
            // than the time it was open. That is the silent death this
            // module cannot prevent but must not hide.
            log::warn!(
                "capture delivered {} ms of audio in {} ms of recording without reporting an error",
                captured.as_millis(),
                expected_duration.as_millis()
            );
        }

        // A voice-triggered stop records where the stop phrase began, in
        // capture-rate sample units on the same timeline as the buffer. Map it
        // onto the buffer by subtracting the buffer's absolute origin, then drop
        // everything from there on, so the stop phrase itself never reaches
        // transcription. A boundary at the buffer start keeps nothing, which is
        // the correct empty prefix for a stop that began with the first retained
        // sample. A boundary before the buffer start is stale and left alone:
        // it cannot belong to this take.
        let mut trimmed_samples = 0u32;
        if let Some(keep_to) = keep_to_sample {
            if keep_to >= recording.buffer_origin {
                let index = crate::voice_activation::boundary::trailing_keep(
                    recording.buffer_origin,
                    keep_to,
                );
                if index < samples.len() {
                    trimmed_samples = (samples.len() - index) as u32;
                    samples.truncate(index);
                }
            }
        }
        let size_bytes = samples.len() as u64 * std::mem::size_of::<f32>() as u64;

        RecordingResult {
            capture_failed,
            metrics: RecordingMetrics {
                duration: live_duration.unwrap_or(expected_duration),
                has_live_samples: live_duration.is_some(),
                expected_duration,
                size_bytes,
                capture_fault: drained,
            },
            audio: RecordedAudio {
                samples,
                sample_rate,
                trimmed_samples,
            },
        }
    }

    impl LocalRecordingManager {
        fn is_recording(&self) -> bool {
            self.release_pending() || self.current_sample_rate().is_some()
        }

        fn warm_sample_rate(&self) -> Option<u32> {
            self.warm
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .as_ref()
                .map(|warm| warm.sample_rate)
        }

        fn stop(&self) -> Result<RecordingResult, RecordingError> {
            if self.discard_unreleased_stream()? {
                return Ok(RecordingResult {
                    audio: RecordedAudio {
                        samples: Vec::new(),
                        sample_rate: 0,
                        trimmed_samples: 0,
                    },
                    metrics: RecordingMetrics {
                        duration: Duration::ZERO,
                        has_live_samples: false,
                        expected_duration: Duration::ZERO,
                        size_bytes: 0,
                        capture_fault: None,
                    },
                    capture_failed: true,
                });
            }
            let mut result = None;
            let release_failed =
                self.stop_with_handoff(Some(Duration::ZERO), |audio| result = Some(audio))?;
            self.check_release()?;
            let mut result = result.ok_or(RecordingError::NotRecording)?;
            result.capture_failed |= release_failed;
            Ok(result)
        }

        fn set_preferred_input_device(&self, name: Option<String>) {
            let sanitized = name
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty());

            // The command layer sets this on every press, so an unchanged value
            // has to cost nothing. Reopening the held stream on every press
            // would turn the pre-warm into a device open per press, which is the
            // exact cost it exists to remove.
            let unchanged = match self.preferred_input_name.lock() {
                Ok(mut guard) => {
                    if *guard == sanitized {
                        true
                    } else {
                        *guard = sanitized;
                        false
                    }
                }
                Err(poisoned) => {
                    let mut guard = poisoned.into_inner();
                    if *guard == sanitized {
                        true
                    } else {
                        *guard = sanitized;
                        false
                    }
                }
            };
            if unchanged {
                return;
            }

            if let Ok(mut cache) = self.last_successful_device.lock() {
                let preferred = self
                    .preferred_input_name
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .as_deref()
                    .map(str::to_ascii_lowercase);
                if cache
                    .as_ref()
                    .is_some_and(|entry| entry.preference != preferred)
                {
                    *cache = None;
                }
            }

            // A held stream belongs to the device it was opened on, so a changed
            // preference must not leave it recording the old microphone. Closing
            // it here means the change takes effect immediately instead of after
            // the linger window, and it clears the indicator for a device the
            // user just moved off.
            if self.has_warm_stream() {
                log::info!("preferred input changed; closing the warm stream for the old device");
                self.close_warm();

                // A held microphone has to follow the choice, not only stop
                // using the old device. Closing alone would leave "keep it
                // ready" on and the microphone shut, so the indicator would go
                // out and the next press would open cold with no hint why.
                if self.linger_ms.load(Ordering::SeqCst) == WARM_FOREVER_MS {
                    let preroll = Duration::from_micros(self.preroll_micros.load(Ordering::SeqCst));
                    if let Err(err) = self.open_warm(preroll) {
                        log::warn!("could not reopen on the new preferred device: {err}");
                    }
                }
            }
        }

        fn clear_device_cache(&self) {
            if let Ok(mut cache) = self.last_successful_device.lock() {
                self.selection_generation.fetch_add(1, Ordering::SeqCst);
                *cache = None;
            }
        }

        fn current_sample_rate(&self) -> Option<u32> {
            let guard = match self.inner.lock() {
                Ok(inner) => inner,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.as_ref().map(|active| active.sample_rate)
        }
    }

    /// A task queued for the capture worker, tagged with its submission order.
    ///
    /// The channel and the latest-wins slots are two queues, and a task that
    /// had to be stashed can be older than one submitted to the channel after
    /// room freed up. The sequence lets the worker apply a stashed instruction
    /// before a later task that would otherwise overtake it.
    struct WorkerTask<T> {
        seq: u64,
        run: Box<dyn FnOnce(&T) + Send>,
    }

    /// Takes the pending instruction from a latest-wins mailbox.
    ///
    /// A poisoned mailbox still yields its instruction: the guard only holds a
    /// plain `Option`, so a prior panic cannot corrupt it. A mailbox the worker
    /// itself holds is left for its next tick.
    fn take_intent<T>(intent: &std::sync::Mutex<Option<WorkerTask<T>>>) -> Option<WorkerTask<T>> {
        match intent.try_lock() {
            Ok(mut guard) => guard.take(),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner().take(),
            Err(std::sync::TryLockError::WouldBlock) => None,
        }
    }

    /// Takes the pending instruction only when it was submitted before
    /// `before`. A newer one stays in its slot for a later tick.
    ///
    /// Unlike `take_intent`, this waits for the slot: a start that runs while a
    /// submitter holds the lock would miss an older wake seed, and the accepted
    /// take would lose the speech that followed the wake phrase.
    fn take_intent_before<T>(
        intent: &std::sync::Mutex<Option<WorkerTask<T>>>,
        before: u64,
    ) -> Option<WorkerTask<T>> {
        let take_if_older = |slot: &mut Option<WorkerTask<T>>| {
            if slot.as_ref().is_some_and(|task| task.seq < before) {
                slot.take()
            } else {
                None
            }
        };
        match intent.lock() {
            Ok(mut guard) => take_if_older(&mut guard),
            Err(poisoned) => take_if_older(&mut poisoned.into_inner()),
        }
    }

    /// One latest-wins slot per capture-policy instruction kind.
    ///
    /// A single shared slot let a newer instruction of one kind displace a
    /// pending one of another: a wake-seed clear dropped a pending
    /// `release_hold`, and the microphone stayed held. Each kind keeps its own
    /// slot, so no instruction can starve another, and each still holds only the
    /// most recent instruction of its own kind.
    #[derive(Clone, Copy, Debug)]
    enum PolicyKind {
        /// Let go of an indefinite hold.
        Release,
        /// Change how long the stream lingers after a stop.
        Linger,
        /// Replace or drop the audio captured after a wake phrase.
        Seed,
    }

    struct PolicySlots<T> {
        release: std::sync::Mutex<Option<WorkerTask<T>>>,
        linger: std::sync::Mutex<Option<WorkerTask<T>>>,
        seed: std::sync::Mutex<Option<WorkerTask<T>>>,
    }

    impl<T> PolicySlots<T> {
        fn new() -> Self {
            Self {
                release: std::sync::Mutex::new(None),
                linger: std::sync::Mutex::new(None),
                seed: std::sync::Mutex::new(None),
            }
        }

        fn slot(&self, kind: PolicyKind) -> &std::sync::Mutex<Option<WorkerTask<T>>> {
            match kind {
                PolicyKind::Release => &self.release,
                PolicyKind::Linger => &self.linger,
                PolicyKind::Seed => &self.seed,
            }
        }

        /// Drains every slot in submission order, so a held microphone is let
        /// go before a later instruction can change how the stream is held.
        fn drain(&self) -> Vec<WorkerTask<T>> {
            let mut tasks: Vec<_> = [&self.release, &self.linger, &self.seed]
                .into_iter()
                .filter_map(take_intent)
                .collect();
            tasks.sort_by_key(|task| task.seq);
            tasks
        }

        /// Drains only the instructions submitted before `before`, in order.
        /// A newer instruction stays in its slot for the task that follows it.
        fn drain_before(&self, before: u64) -> Vec<WorkerTask<T>> {
            let mut tasks: Vec<_> = [&self.release, &self.linger, &self.seed]
                .into_iter()
                .filter_map(|slot| take_intent_before(slot, before))
                .collect();
            tasks.sort_by_key(|task| task.seq);
            tasks
        }
    }

    #[derive(Debug)]
    struct WorkerUnavailable;

    impl std::fmt::Display for WorkerUnavailable {
        fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("recording worker is unavailable")
        }
    }

    impl std::error::Error for WorkerUnavailable {}

    /// Runs a channel task after any stashed instruction submitted before it,
    /// so a wake seed that had to wait for channel room reaches the recorder
    /// before the start that consumes it.
    fn run_ordered<T>(resource: &T, policy: &PolicySlots<T>, task: WorkerTask<T>) {
        for stashed in policy.drain_before(task.seq) {
            (stashed.run)(resource);
        }
        (task.run)(resource);
    }

    // The resource is constructed, accessed and dropped on the worker. The
    // commands, not the potentially !Send resource, cross the thread boundary.
    struct ThreadBoundWorker<T> {
        sender: Option<std::sync::mpsc::SyncSender<WorkerTask<T>>>,
        failed: Arc<AtomicBool>,
        /// Durable store for the most recent capture-policy instruction of each
        /// kind when the channel is full. The worker checks these after each
        /// tick and applies every pending task, so the latest intent of each kind
        /// is never silently dropped.
        policy: Arc<PolicySlots<T>>,
        /// The same for timed queries, kept in its own mailbox. Sharing one
        /// mailbox let a health query replace a pending `release_hold`, so the
        /// worker ran the query and never released the microphone.
        query_intent: Arc<std::sync::Mutex<Option<WorkerTask<T>>>>,
        /// A mailbox for a request the worker must run even when a newer query
        /// arrives behind it. Resume recovery lives here: a voice-activation
        /// health query landing while the worker is busy used to replace the
        /// parked recovery, and the wake then reported `Unavailable` without ever
        /// touching the microphone.
        repair_intent: Arc<std::sync::Mutex<Option<WorkerTask<T>>>>,
        /// Next submission number, shared by the channel and every slot.
        next_seq: Arc<AtomicU64>,
    }

    struct WorkerFailureGuard(Arc<AtomicBool>);

    impl Drop for WorkerFailureGuard {
        fn drop(&mut self) {
            if std::thread::panicking() {
                self.0.store(true, Ordering::SeqCst);
            }
        }
    }

    impl<T: 'static> ThreadBoundWorker<T> {
        fn new(create: impl FnOnce() -> T + Send + 'static, tick: fn(&T)) -> Self {
            let (sender, receiver) = std::sync::mpsc::sync_channel::<WorkerTask<T>>(1);
            let failed = Arc::new(AtomicBool::new(false));
            let worker_failed = Arc::clone(&failed);
            let policy: Arc<PolicySlots<T>> = Arc::new(PolicySlots::new());
            let query_intent: Arc<std::sync::Mutex<Option<WorkerTask<T>>>> =
                Arc::new(std::sync::Mutex::new(None));
            let repair_intent: Arc<std::sync::Mutex<Option<WorkerTask<T>>>> =
                Arc::new(std::sync::Mutex::new(None));
            let next_seq = Arc::new(AtomicU64::new(0));
            let worker_policy = Arc::clone(&policy);
            let worker_query = Arc::clone(&query_intent);
            let worker_repair = Arc::clone(&repair_intent);
            let result = std::thread::Builder::new()
                .name("cpal-recorder".into())
                .spawn(move || {
                    let _failure_guard = WorkerFailureGuard(worker_failed);
                    let resource = create();
                    loop {
                        tick(&resource);
                        // Apply any stashed instruction submitted before the
                        // next channel task, so a wake seed that had to wait for
                        // room is applied before the start that consumes it.
                        // A channel task older than a stashed one still runs
                        // first, and a query stays behind both.
                        match receiver.try_recv() {
                            Ok(task) => {
                                run_ordered(&resource, &worker_policy, task);
                                continue;
                            }
                            Err(std::sync::mpsc::TryRecvError::Empty) => {}
                            Err(std::sync::mpsc::TryRecvError::Disconnected) => break,
                        }
                        // Apply any instruction left by a try_send_policy that
                        // could not enter the channel. Policy runs before a
                        // query, so a pending release is applied even when both
                        // hold something.
                        for task in worker_policy.drain() {
                            (task.run)(&resource);
                        }
                        // A parked recovery runs before any query, so a health
                        // query that arrived later cannot starve it.
                        if let Some(task) = take_intent(&worker_repair) {
                            (task.run)(&resource);
                        }
                        if let Some(task) = take_intent(&worker_query) {
                            (task.run)(&resource);
                        }
                        match receiver.recv_timeout(Duration::from_millis(25)) {
                            Ok(task) => run_ordered(&resource, &worker_policy, task),
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                    }
                });
            let sender = match result {
                Ok(_) => Some(sender),
                Err(error) => {
                    log::error!("Failed to spawn recording worker: {error}");
                    None
                }
            };
            Self {
                sender,
                failed,
                policy,
                query_intent,
                repair_intent,
                next_seq,
            }
        }

        /// Tags a task with the next submission number.
        fn next_task(&self, task: impl FnOnce(&T) + Send + 'static) -> WorkerTask<T> {
            WorkerTask {
                seq: self.next_seq.fetch_add(1, Ordering::SeqCst),
                run: Box::new(task),
            }
        }

        fn send(&self, task: impl FnOnce(&T) + Send + 'static) -> Result<(), WorkerUnavailable> {
            let worker = self.sender.as_ref().ok_or(WorkerUnavailable)?;
            if worker.send(self.next_task(task)).is_err() {
                self.failed.store(true, Ordering::SeqCst);
                return Err(WorkerUnavailable);
            }
            Ok(())
        }

        /// Submits a policy instruction with latest-wins semantics per kind:
        /// when the channel is full, the task is stored in that kind's slot
        /// instead of being dropped. The worker applies it on its next tick,
        /// before any query. Callers stay non-blocking and the most recent
        /// instruction of each kind is never lost.
        fn try_send_policy(
            &self,
            kind: PolicyKind,
            task: impl FnOnce(&T) + Send + 'static,
        ) -> Result<(), WorkerUnavailable> {
            self.try_send_latest_into(self.policy.slot(kind), task)
        }

        /// A query may be superseded by a newer query, which drops the older reply
        /// sender, but it can never displace a capture-policy instruction or a
        /// repair.
        fn try_send_latest_into(
            &self,
            intent: &std::sync::Mutex<Option<WorkerTask<T>>>,
            task: impl FnOnce(&T) + Send + 'static,
        ) -> Result<(), WorkerUnavailable> {
            let worker = self.sender.as_ref().ok_or(WorkerUnavailable)?;
            let queued = self.next_task(task);
            match worker.try_send(queued) {
                Ok(()) => Ok(()),
                Err(std::sync::mpsc::TrySendError::Full(queued)) => {
                    // Channel full: preserve the latest instruction for the
                    // worker's next tick instead of discarding it. The worker
                    // holds the lock only for a take() on its tick.
                    let mut guard = intent.lock().unwrap_or_else(PoisonError::into_inner);
                    *guard = Some(queued);
                    Ok(())
                }
                Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                    self.failed.store(true, Ordering::SeqCst);
                    Err(WorkerUnavailable)
                }
            }
        }

        fn call<R: Send + 'static>(
            &self,
            task: impl FnOnce(&T) -> R + Send + 'static,
        ) -> Result<R, WorkerUnavailable> {
            let (sender, receiver) = std::sync::mpsc::sync_channel(1);
            self.send(move |resource| {
                let result = task(resource);
                let _ = sender.send(result);
            })?;
            receiver.recv().map_err(|_| {
                self.failed.store(true, Ordering::SeqCst);
                WorkerUnavailable
            })
        }

        /// Runs a task on the worker, giving up after `timeout`. A caller that
        /// has to finish anyway, such as a local-data wipe, must not wait out a
        /// device operation that wedged. The task is submitted without blocking,
        /// because a wedged worker leaves the channel full and a blocking send
        /// would wait forever before the deadline even starts. A timeout leaves
        /// the worker marked healthy: it is busy, not dead. A query goes to its
        /// own mailbox, so it cannot replace a pending capture-policy
        /// instruction such as `release_hold`.
        fn call_timeout<R: Send + 'static>(
            &self,
            task: impl FnOnce(&T) -> R + Send + 'static,
            timeout: Duration,
        ) -> Result<R, String> {
            self.call_timeout_into(&self.query_intent, task, timeout)
        }

        /// A timed request the worker must run, submitted so that a newer query
        /// cannot replace it.
        fn call_repair<R: Send + 'static>(
            &self,
            task: impl FnOnce(&T) -> R + Send + 'static,
            timeout: Duration,
        ) -> Result<R, String> {
            self.call_timeout_into(&self.repair_intent, task, timeout)
        }

        fn call_timeout_into<R: Send + 'static>(
            &self,
            intent: &std::sync::Mutex<Option<WorkerTask<T>>>,
            task: impl FnOnce(&T) -> R + Send + 'static,
            timeout: Duration,
        ) -> Result<R, String> {
            let (sender, receiver) = std::sync::mpsc::sync_channel(1);
            self.try_send_latest_into(intent, move |resource| {
                let result = task(resource);
                let _ = sender.send(result);
            })
            .map_err(|error| error.to_string())?;
            receiver.recv_timeout(timeout).map_err(|error| match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    format!("recording worker did not answer within {timeout:?}")
                }
                // A newer latest-wins request replaces the queued task, which
                // drops its reply sender. That closes the channel while the
                // worker is still alive, so a disconnected reply must not
                // latch the sticky `failed` flag: the caller still gets an
                // error, and a genuinely dead worker is reported by the next
                // `call`.
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "the request was superseded before the worker answered".to_owned()
                }
            })
        }
    }

    /// Status is published by the thread that owns the stream, never by a
    /// caller waiting for it. A panicked or wedged worker therefore remains
    /// conservatively active until physical teardown has actually completed.
    /// Zero is idle, MAX is opening/unknown, and other values encode rate + 1.
    struct RecorderActivity {
        state: AtomicU64,
        /// The wake boundary this take was started from, or `NO_WAKE_ORIGIN`
        /// for a manual take. The worker binds a deferred stop to the take that
        /// produced it, so a manual take is not stopped by a stale wake's stop.
        wake_origin: AtomicU64,
    }

    impl Default for RecorderActivity {
        fn default() -> Self {
            Self {
                state: AtomicU64::new(0),
                wake_origin: AtomicU64::new(Self::NO_WAKE_ORIGIN),
            }
        }
    }

    impl RecorderActivity {
        const UNKNOWN: u64 = u64::MAX;
        const NO_WAKE_ORIGIN: u64 = u64::MAX;

        fn opening(&self) {
            // Do not touch `wake_origin` here. This runs before the start is
            // known to be accepted, and a start rejected with `AlreadyRecording`
            // must leave the active take's origin intact.
            self.state.store(Self::UNKNOWN, Ordering::SeqCst);
        }

        fn started(&self, sample_rate: Option<u32>) {
            self.state.store(
                sample_rate.map_or(Self::UNKNOWN, |rate| u64::from(rate) + 1),
                Ordering::SeqCst,
            );
        }

        fn released(&self) {
            self.state.store(0, Ordering::SeqCst);
            self.wake_origin
                .store(Self::NO_WAKE_ORIGIN, Ordering::SeqCst);
        }

        fn is_recording(&self) -> bool {
            self.state.load(Ordering::SeqCst) != 0
        }

        fn sample_rate(&self) -> Option<u32> {
            let value = self.state.load(Ordering::SeqCst);
            if value == 0 || value == Self::UNKNOWN {
                None
            } else {
                Some((value - 1) as u32)
            }
        }

        fn set_wake_origin(&self, origin: Option<u64>) {
            self.wake_origin
                .store(origin.unwrap_or(Self::NO_WAKE_ORIGIN), Ordering::SeqCst);
        }

        fn wake_origin(&self) -> Option<u64> {
            let value = self.wake_origin.load(Ordering::SeqCst);
            (value != Self::NO_WAKE_ORIGIN).then_some(value)
        }
    }

    pub struct RecordingManager {
        worker: ThreadBoundWorker<LocalRecordingManager>,
        activity: Arc<RecorderActivity>,
        /// A direct reference to the policy-generation atomic so the stop path
        /// can read the current generation without dispatching through the
        /// worker, which would block on a stalled thread.
        linger_policy_generation: Arc<AtomicU64>,
        /// A direct reference to the resume-recovery atomic for the same
        /// reason: a timed-out query would report zero, which the voice worker
        /// reads as a fresh recovery.
        resume_recoveries: Arc<AtomicU64>,
    }

    impl RecordingManager {
        pub fn new() -> Self {
            let linger_policy_generation = Arc::new(AtomicU64::new(0));
            let resume_recoveries = Arc::new(AtomicU64::new(0));
            let worker_generation = Arc::clone(&linger_policy_generation);
            let worker_recoveries = Arc::clone(&resume_recoveries);
            Self {
                worker: ThreadBoundWorker::new(
                    move || {
                        LocalRecordingManager::new_with_shared_generations(
                            worker_generation,
                            worker_recoveries,
                        )
                    },
                    LocalRecordingManager::expire_linger,
                ),
                activity: Arc::new(RecorderActivity::default()),
                linger_policy_generation,
                resume_recoveries,
            }
        }
    }

    struct ReleaseOutcome {
        released: bool,
        capture_failed: bool,
    }

    /// The capture result is independent of the release signal: a blocked or
    /// panicking driver cannot be mistaken for successful physical teardown.
    fn await_recording_handoff(
        result_rx: std::sync::mpsc::Receiver<Result<RecordingResult, RecordingError>>,
        released_rx: std::sync::mpsc::Receiver<ReleaseOutcome>,
        worker_failed: &AtomicBool,
        release_grace: Duration,
    ) -> Result<RecordingResult, Box<dyn std::error::Error>> {
        let mut result = result_rx
            .recv()
            .map_err(|_| {
                worker_failed.store(true, Ordering::SeqCst);
                WorkerUnavailable
            })?
            .map_err(|error| Box::new(error) as Box<dyn std::error::Error>)?;
        match released_rx.recv_timeout(release_grace) {
            Ok(outcome) => {
                result.capture_failed |= !outcome.released || outcome.capture_failed;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => result.capture_failed = true,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                worker_failed.store(true, Ordering::SeqCst);
                result.capture_failed = true;
            }
        }
        Ok(result)
    }

    impl RecordingManager {
        fn handoff(
            &self,
            linger: Option<Duration>,
        ) -> Result<RecordingResult, Box<dyn std::error::Error>> {
            const RELEASE_GRACE: Duration = Duration::from_secs(2);
            let (result_tx, result_rx) = std::sync::mpsc::sync_channel(1);
            let (released_tx, released_rx) = std::sync::mpsc::sync_channel(1);
            let activity = Arc::clone(&self.activity);
            self.worker.send(move |recorder| {
                let capture_failed = match recorder.stop_with_handoff(linger, |result| {
                    let _ = result_tx.send(Ok(result));
                }) {
                    Ok(failed) => failed,
                    Err(error) => {
                        let _ = result_tx.send(Err(error));
                        true
                    }
                };
                let outcome = ReleaseOutcome {
                    released: !recorder.is_recording(),
                    capture_failed,
                };
                // The worker does not publish release until stream destruction
                // has actually returned on its owning thread.
                if outcome.released {
                    activity.released();
                }
                let _ = released_tx.send(outcome);
            })?;
            await_recording_handoff(result_rx, released_rx, &self.worker.failed, RELEASE_GRACE)
        }
    }

    impl Recorder for RecordingManager {
        fn capture_health(&self) -> crate::platform::CaptureHealth {
            // The voice worker asks this on its quiet path, so it must not wait
            // on a manager thread that may itself be wedged. A manager that
            // cannot answer in time is reported as unknown, which the worker
            // retries rather than reading as a stop.
            self.worker
                .call_timeout(
                    LocalRecordingManager::current_capture_health,
                    CAPTURE_HEALTH_TIMEOUT,
                )
                .unwrap_or(crate::platform::CaptureHealth::Unknown)
        }

        fn capture_recovery_generation(&self) -> u64 {
            // Read from the shared atomic rather than asking the worker. A
            // timed-out query would answer zero, and zero after a proven
            // recovery is a change the voice worker would act on.
            self.resume_recoveries.load(Ordering::SeqCst)
        }

        fn start(
            &self,
            level_callback: Option<LevelCallback>,
            chunk_callback: Option<ChunkCallback>,
        ) -> Result<(), Box<dyn std::error::Error>> {
            let activity = Arc::clone(&self.activity);
            self.worker
                .call(move |recorder| {
                    // Set this before touching the driver. If it panics or
                    // hangs while opening, no other thread can prove release.
                    activity.opening();
                    let result = recorder.start_recording(level_callback, chunk_callback);
                    // Only a start this press won owns the origin. A start that
                    // returned `AlreadyRecording` must not relabel the take that
                    // is already recording.
                    if result.is_ok() {
                        activity.set_wake_origin(None);
                    }
                    let rate = recorder.current_sample_rate();
                    if result.is_ok() || rate.is_some() || recorder.release_pending() {
                        activity.started(rate);
                    } else {
                        activity.released();
                    }
                    result
                })?
                .map_err(|err| Box::new(err) as _)
        }

        fn start_with_trim(
            &self,
            level_callback: Option<LevelCallback>,
            chunk_callback: Option<ChunkCallback>,
            keep_from_sample: Option<u64>,
        ) -> Result<(), Box<dyn std::error::Error>> {
            let activity = Arc::clone(&self.activity);
            self.worker
                .call(move |recorder| {
                    activity.opening();
                    let result = recorder.start_recording_with_trim(
                        level_callback,
                        chunk_callback,
                        keep_from_sample,
                    );
                    // Publish the wake origin only once this start is accepted.
                    // A rejected start keeps the active take's origin, so the
                    // worker's deferred stop still binds to the right take.
                    if result.is_ok() {
                        activity.set_wake_origin(keep_from_sample);
                    }
                    let rate = recorder.current_sample_rate();
                    if result.is_ok() || rate.is_some() || recorder.release_pending() {
                        activity.started(rate);
                    } else {
                        activity.released();
                    }
                    result
                })?
                .map_err(|err| Box::new(err) as _)
        }

        fn set_wake_seed(&self, origin: u64, sample_rate: u32, generation: u64, samples: Vec<f32>) {
            // Non-blocking: the activation worker calls this from its own thread,
            // and a blocking call into a wedged capture worker would hold that
            // thread forever. Only the latest seed matters, so the seed slot is
            // latest-wins.
            if let Err(error) = self
                .worker
                .try_send_policy(PolicyKind::Seed, move |recorder| {
                    recorder.set_wake_seed(origin, sample_rate, generation, samples)
                })
            {
                log::error!("Failed to hand the voice activation wake seed to capture: {error}");
            }
        }

        fn clear_wake_seed(&self) {
            // Non-blocking for the same reason: the stop and decline paths must
            // not wait on a wedged capture worker.
            if let Err(error) = self
                .worker
                .try_send_policy(PolicyKind::Seed, LocalRecordingManager::clear_wake_seed)
            {
                log::error!("Failed to clear the voice activation wake seed: {error}");
            }
        }

        fn stop(&self) -> Result<RecordingResult, Box<dyn std::error::Error>> {
            let activity = Arc::clone(&self.activity);
            let (result, released) = self.worker.call(move |recorder| {
                let result = recorder.stop();
                let released = !recorder.is_recording();
                // An unconfirmed release keeps the sealed stream reserved.
                // Release is published only after successful destruction.
                if released {
                    activity.released();
                }
                (result, released)
            })?;
            if !released {
                return Err("Recording release is pending".into());
            }
            result.map_err(|error| Box::new(error) as _)
        }

        fn stop_for_handoff(&self) -> Result<RecordingResult, Box<dyn std::error::Error>> {
            self.handoff(None)
        }

        fn stop_for_handoff_with_linger(
            &self,
            linger: Duration,
        ) -> Result<RecordingResult, Box<dyn std::error::Error>> {
            self.handoff(Some(linger))
        }

        fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
            self.worker
                .call(LocalRecordingManager::pause_recording)?
                .map_err(|err| Box::new(err) as _)
        }

        fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
            self.worker
                .call(LocalRecordingManager::resume_recording)?
                .map_err(|err| Box::new(err) as _)
        }

        fn set_preferred_input_device(&self, name: Option<String>) {
            if let Err(error) = self
                .worker
                .call(move |recorder| recorder.set_preferred_input_device(name))
            {
                log::error!("Failed to set recording device: {error}");
            }
        }

        fn clear_device_cache(&self) {
            if let Err(error) = self.worker.call(LocalRecordingManager::clear_device_cache) {
                log::error!("Failed to clear recording device cache: {error}");
            }
        }

        fn is_recording(&self) -> bool {
            self.worker.failed.load(Ordering::SeqCst)
                || self.activity.is_recording()
                || capture_cleanup_uncertain()
        }

        fn wake_origin(&self) -> Option<u64> {
            self.activity.wake_origin()
        }

        fn current_sample_rate(&self) -> Option<u32> {
            if self.worker.failed.load(Ordering::SeqCst) {
                None
            } else {
                self.activity.sample_rate()
            }
        }
    }

    /// Applies a tap change on the capture worker and gives up after
    /// `timeout`. A query that times out stays in the worker's mailbox and runs
    /// when the worker recovers. An install that landed then would replace the
    /// tap of the worker a newer start already installed, and a stale detach
    /// would remove a newer worker's tap. The closure therefore checks this flag
    /// first and does nothing once the caller has given up.
    fn set_tap_within(
        manager: &RecordingManager,
        tap: Option<crate::platform::AudioTap>,
        timeout: Duration,
    ) -> Result<(), String> {
        let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let guard = Arc::clone(&cancelled);
        let result = manager.worker.call_timeout(
            move |recorder| {
                if !guard.load(std::sync::atomic::Ordering::SeqCst) {
                    recorder.set_audio_tap(tap);
                }
            },
            timeout,
        );
        if result.is_err() {
            cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        result
    }

    impl crate::platform::WarmCapture for RecordingManager {
        fn warm_sample_rate(&self) -> Option<u32> {
            self.worker
                .call(LocalRecordingManager::warm_sample_rate)
                .ok()
                .flatten()
        }

        fn configure_warm(
            &self,
            preroll: Duration,
            linger_ms: Option<u64>,
            hold: bool,
            preferred: Option<String>,
        ) -> Result<(), String> {
            self.worker
                .call(move |recorder| {
                    if let Some(linger_ms) = linger_ms.filter(|_| !hold) {
                        recorder.set_linger(Duration::from_millis(linger_ms));
                    }
                    recorder.set_preroll(preroll);
                    recorder.set_preferred_device(preferred);
                    recorder.warm_open(preroll)?;
                    if hold {
                        recorder.promote_to_hold();
                    }
                    Ok(())
                })
                .map_err(|error| error.to_string())?
        }

        fn warm_open(&self, preroll: Duration) -> Result<(), String> {
            self.worker
                .call(move |r| r.warm_open(preroll))
                .map_err(|error| error.to_string())?
        }

        fn set_preroll(&self, preroll: Duration) {
            if let Err(error) = self.worker.call(move |r| r.set_preroll(preroll)) {
                log::error!("{error}");
            }
        }

        fn prepare(&self, preferred: Option<&str>) -> Result<String, String> {
            let preferred = preferred.map(str::to_owned);
            self.worker
                .call(move |r| r.prepare(preferred.as_deref()))
                .map_err(|error| error.to_string())?
        }

        fn set_preferred_device(&self, preferred: Option<String>) {
            if let Err(error) = self.worker.call(move |r| r.set_preferred_device(preferred)) {
                log::error!("{error}");
            }
        }

        fn refresh_device(&self) {
            if let Err(error) = self.worker.call(LocalRecordingManager::refresh_device) {
                log::error!("{error}");
            }
        }

        fn recover_after_resume(&self) -> crate::platform::AudioRecovery {
            // The worker answers in microseconds when it is healthy, so a bound
            // here is what stops a wedged capture worker from parking the whole
            // resume episode: every later wake would queue behind it and the
            // coordinator would have no way to say why nothing happened.
            match self.worker.call_repair(
                LocalRecordingManager::recover_warm_after_resume,
                CAPTURE_RECOVERY_TIMEOUT,
            ) {
                Ok(recovery) => recovery,
                Err(error) => crate::platform::AudioRecovery::Unavailable { reason: error },
            }
        }

        fn promote_to_hold(&self) {
            if let Err(error) = self.worker.call(LocalRecordingManager::promote_to_hold) {
                log::error!("{error}");
            }
        }

        fn release_hold(&self) {
            // Non-blocking and latest-wins: try_send_policy returns
            // immediately if the worker's channel buffer is full, preserving
            // the instruction in the release slot instead of dropping
            // it. A stuck or wedged worker must not delay callers (such as the
            // stop reply path) that only need to signal policy intent.
            if let Err(error) = self
                .worker
                .try_send_policy(PolicyKind::Release, LocalRecordingManager::release_hold)
            {
                log::error!("{error}");
            }
        }

        fn warm_close(&self) {
            if let Err(error) = self.worker.call(LocalRecordingManager::close_warm) {
                log::error!("{error}");
            }
        }

        fn is_ready(&self) -> bool {
            self.worker
                .call(LocalRecordingManager::is_ready)
                .unwrap_or(false)
        }

        fn has_held_stream(&self) -> bool {
            self.worker
                .call(LocalRecordingManager::has_held_stream)
                .unwrap_or(false)
        }

        fn set_linger(&self, linger_ms: u64) {
            // Non-blocking and latest-wins: try_send_policy returns
            // immediately if the worker's channel buffer is full, preserving
            // the instruction in the linger slot instead of dropping
            // the latest policy update.
            if let Err(error) = self.worker.try_send_policy(PolicyKind::Linger, move |r| {
                r.set_linger(Duration::from_millis(linger_ms))
            }) {
                log::error!("{error}");
            }
        }

        fn set_linger_if_current(&self, linger_ms: u64, expected_generation: u64) {
            // Non-blocking, latest-wins and conditional: the worker checks
            // the policy generation before applying, so a snapshot taken
            // before a newer set_microphone_linger is rejected instead of
            // overwriting it. A full queue preserves the instruction in the
            // linger slot rather than dropping it.
            if let Err(error) = self.worker.try_send_policy(PolicyKind::Linger, move |r| {
                r.apply_linger_if_current(Duration::from_millis(linger_ms), expected_generation)
            }) {
                log::error!("{error}");
            }
        }

        fn linger_policy_generation(&self) -> u64 {
            // Direct atomic read, no worker dispatch. The stop path calls this
            // while the worker may be stalled on a slow device operation; going
            // through `worker.call()` would block on `receiver.recv()` and hang
            // the stop reply.
            self.linger_policy_generation.load(Ordering::SeqCst)
        }

        fn set_audio_tap(&self, tap: Option<crate::platform::AudioTap>) {
            if let Err(error) = self
                .worker
                .call(move |recorder| recorder.set_audio_tap(tap))
            {
                log::error!("Failed to set the voice activation audio tap: {error}");
            }
        }

        fn install_audio_tap(
            &self,
            tap: crate::platform::AudioTap,
            timeout: Duration,
        ) -> Result<(), String> {
            set_tap_within(self, Some(tap), timeout)
        }

        fn detach_audio_tap(&self, timeout: Duration) -> Result<(), String> {
            set_tap_within(self, None, timeout)
        }

        fn finish_capture_teardown(&self, timeout: Duration) -> Result<(), String> {
            let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let guard = Arc::clone(&cancelled);
            let result = self.worker.call_timeout(
                move |recorder| {
                    // A teardown whose caller timed out must not close a stream
                    // a later voice activation start opened on the same worker.
                    if guard.load(std::sync::atomic::Ordering::SeqCst) {
                        return false;
                    }
                    recorder.clear_wake_seed();
                    recorder.close_warm();
                    // A release can fail and retain the driver. The wipe must
                    // report that instead of claiming the microphone is closed.
                    recorder.release_pending()
                },
                timeout,
            );
            if result.is_err() {
                cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            result.and_then(|blocked| {
                if blocked {
                    Err("warm capture stream release is unconfirmed".to_owned())
                } else {
                    Ok(())
                }
            })
        }

        fn clear_wake_seed(&self) {
            // Non-blocking: the stop and decline commands call this, and a
            // blocking call into a wedged capture worker would stall the renderer
            // before it can reach the wipe. The seed slot keeps the instruction
            // for the worker's next tick.
            if let Err(error) = self
                .worker
                .try_send_policy(PolicyKind::Seed, LocalRecordingManager::clear_wake_seed)
            {
                log::error!("Failed to clear the voice activation wake seed: {error}");
            }
        }

        fn status_line(&self) -> String {
            self.worker
                .call(LocalRecordingManager::status_line)
                .unwrap_or_else(|error| error.to_string())
        }

        fn last_startup(&self) -> Option<Vec<(String, u64)>> {
            self.worker
                .call(LocalRecordingManager::last_startup)
                .unwrap_or_default()
        }
    }

    impl LocalRecordingManager {
        fn warm_open(&self, preroll: Duration) -> Result<(), String> {
            self.open_warm(preroll).map_err(|err| err.to_string())
        }

        fn prepare(&self, preferred: Option<&str>) -> Result<String, String> {
            self.prepare_device(preferred)
                .map_err(|err| err.to_string())
        }

        fn set_preferred_device(&self, preferred: Option<String>) {
            // The same setter the press path uses, so a hold and the press that
            // adopts it cannot disagree about which device is preferred.
            self.set_preferred_input_device(preferred);
        }

        fn refresh_device(&self) {
            self.refresh_warm_device();
        }

        fn is_ready(&self) -> bool {
            // The dialog shows this and the user trusts it. A held stream that
            // has delivered nothing is not ready: a press would adopt it and
            // record silence.
            self.warm_is_usable()
        }

        fn has_held_stream(&self) -> bool {
            self.has_warm_stream()
        }

        fn last_startup(&self) -> Option<Vec<(String, u64)>> {
            self.last_startup_summary().map(|summary| {
                let mut stages = vec![(
                    "total".to_string(),
                    summary.total.as_micros().min(u128::from(u64::MAX)) as u64,
                )];
                for mark in &summary.stages {
                    stages.push((
                        mark.stage.as_str().to_string(),
                        mark.at.as_micros().min(u128::from(u64::MAX)) as u64,
                    ));
                }
                if let Some(wait) = summary.first_pcm {
                    stages.push((
                        "first_pcm_wait".to_owned(),
                        wait.as_micros().min(u128::from(u64::MAX)) as u64,
                    ));
                }
                stages
            })
        }
    }

    fn should_avoid_input_device(device: &Device, default_output_name: Option<&str>) -> bool {
        let device_name = device.name().ok();
        let name_match = device_name
            .as_deref()
            .map(|name| {
                let lower = name.to_ascii_lowercase();
                super::LOW_QUALITY_INPUT_KEYWORDS
                    .iter()
                    .any(|keyword| lower.contains(keyword))
            })
            .unwrap_or(false);

        let output_match = default_output_name.is_some_and(|name| {
            let lower = name.to_ascii_lowercase();
            super::LOW_QUALITY_INPUT_KEYWORDS
                .iter()
                .any(|keyword| lower.contains(keyword))
        });

        if name_match && output_match {
            return true;
        }

        if let Ok(config) = device.default_input_config() {
            if config.sample_rate().0 <= 16_000 {
                return true;
            }
        }

        false
    }

    fn is_preferred_input_device_name(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        if super::LOW_QUALITY_INPUT_KEYWORDS
            .iter()
            .any(|keyword| lower.contains(keyword))
        {
            return false;
        }

        lower.contains("microphone") || lower.contains(" mic") || lower.ends_with("mic")
    }

    fn is_builtin_microphone_name(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        lower.contains("built-in")
            || lower.contains("builtin")
            || lower.contains("macbook")
            || lower.contains("mac mini")
            || lower.contains("imac")
            || lower.contains("mac studio")
            || lower.contains("dmic")
            || lower.contains("internal mic")
            || lower.contains("int mic")
    }

    fn name_has_low_quality_keyword(name: &str) -> bool {
        super::label_has_low_quality_keyword(name)
    }

    /// All available hosts with the cpal default host first.
    fn ordered_host_ids() -> Vec<HostId> {
        order_hosts(cpal::default_host().id(), &cpal::available_hosts())
    }

    /// The same ordering, over an explicit list of hosts.
    ///
    /// `ordered_host_ids` can only describe the machine it runs on, which makes
    /// the cross-host fallback untestable: a CI box exposes one host, so a loop
    /// that gave up after the first failure would pass every test here and fail
    /// on a machine with two. This is the same rule factored out, so the order
    /// can be asserted against a list rather than observed on hardware.
    fn order_hosts<Id: Copy + PartialEq>(default: Id, available: &[Id]) -> Vec<Id> {
        let mut ordered: Vec<Id> = Vec::with_capacity(available.len().saturating_add(1));
        // The default is tried first because it is the one the platform routes
        // the user's audio through, but it is not trusted to be in the list:
        // cpal's `available_hosts` has been known to omit it.
        ordered.push(default);
        for id in available {
            // A host listed twice would otherwise be opened twice, and on a
            // backend whose enumeration is unstable that is a second device open
            // on every press for nothing.
            if !ordered.contains(id) {
                ordered.push(*id);
            }
        }
        ordered
    }

    /// Tries each host in turn until one yields a value.
    ///
    /// One host failing is not the press failing: a machine with PulseAudio's
    /// ALSA plugin and a JACK server exposes two, and either can serve the
    /// microphone while the other refuses. A loop that returned the first error
    /// would hand the user "no input device" on a machine that has one.
    ///
    /// Generic over the host type, and over how a host is produced, so the
    /// fallback can be tested with a stand-in host. A CI machine exposes a
    /// single host, so the two-host case is otherwise unreachable here.
    fn try_hosts<Id, H, T>(
        hosts: &[Id],
        mut load: impl FnMut(Id) -> Result<H, RecordingError>,
        mut attempt: impl FnMut(&H) -> Result<T, RecordingError>,
    ) -> Result<(T, Id), RecordingError>
    where
        Id: Copy + std::fmt::Debug,
    {
        // Only a host that loaded and then failed to produce a stream is worth
        // reporting: its message is the one the user can act on ("it is in use",
        // "it was unplugged"). A host that would not load at all says something
        // about this build's backend wiring, not about the microphone, so it is
        // logged and does not become the press's failure. Before this split a
        // refused host replaced a perfectly good "no input device" with an
        // internal "stream build:" message the UI cannot classify.
        let mut attempt_err: Option<RecordingError> = None;
        for id in hosts {
            let host = match load(*id) {
                Ok(host) => host,
                Err(err) => {
                    log::warn!("host {id:?} could not be loaded: {err}");
                    continue;
                }
            };
            match attempt(&host) {
                Ok(value) => return Ok((value, *id)),
                Err(err) => {
                    if matches!(err, RecordingError::ReleaseUncertain(_)) {
                        return Err(err);
                    }
                    log::warn!("host {id:?} did not yield a usable input device: {err}");
                    attempt_err = Some(err);
                }
            }
        }
        Err(attempt_err.unwrap_or(RecordingError::InputDeviceUnavailable))
    }

    /// Runs the candidate loop of one host and returns what recorded.
    ///
    /// Every candidate is tried in order and a failure is remembered rather than
    /// returned: one device that will not open must not hide the one beside it
    /// that will. Returns the last error when none succeed, so a press on a host
    /// whose every device is busy reports that host's failure rather than the
    /// generic "no input device" the caller substitutes when there is no error
    /// to report.
    fn first_working_candidate<T>(
        candidates: Vec<DeviceCandidate>,
        mut open: impl FnMut(&DeviceCandidate) -> Result<T, RecordingError>,
    ) -> Result<(T, DeviceCandidate), RecordingError> {
        let mut last_err: Option<RecordingError> = None;
        for choice in candidates {
            if let Some(reason) = &choice.avoid_reason {
                log::debug!(
                    "deprioritising '{}' ({reason}); will try if others fail",
                    choice.label
                );
            }
            match open(&choice) {
                Ok(recorded) => return Ok((recorded, choice)),
                Err(err) => {
                    if matches!(err, RecordingError::ReleaseUncertain(_)) {
                        return Err(err);
                    }
                    log::error!("failed to start on '{}': {err}", choice.label);
                    last_err = Some(err);
                }
            }
        }
        // An empty candidate list and a list where every candidate failed are
        // different stories with the same meaning for the caller — this host
        // cannot serve the press — so both produce the same error shape.
        Err(last_err.unwrap_or(RecordingError::InputDeviceUnavailable))
    }

    fn ranked_input_candidates(host: &cpal::Host, preferred: Option<&str>) -> Vec<DeviceCandidate> {
        let output = host
            .default_output_device()
            .and_then(|device| device.name().ok());
        let mut candidates = device_candidates_for_host(host, output.as_deref(), preferred);
        // Prefer the matching label, then device quality, then the host default.
        // Stable sorting preserves enumeration order for all other ties.
        candidates.sort_by_key(|candidate| {
            (
                !candidate.matches_preferred,
                candidate.priority,
                !candidate.is_default,
            )
        });
        candidates
    }

    fn resolve_input_candidates(
        host: &cpal::Host,
        preferred: Option<&str>,
        trace: &mut AudioStartupTrace,
    ) -> Vec<DeviceCandidate> {
        let candidates = ranked_input_candidates(host, preferred);
        trace.mark(AudioStartupStage::DeviceResolved);
        candidates
    }

    fn classify_input_build_error(error: cpal::BuildStreamError) -> RecordingError {
        match error {
            cpal::BuildStreamError::CleanupUncertain { err } => {
                RecordingError::ReleaseUncertain(err.to_string())
            }
            error => RecordingError::StreamBuild(error.to_string()),
        }
    }

    fn build_sink_stream<T>(
        device: &Device,
        config: &StreamConfig,
        sink: &Arc<StreamSink>,
    ) -> Result<Stream, RecordingError>
    where
        T: cpal::Sample + cpal::SizedSample,
        f32: cpal::FromSample<T>,
    {
        let channel_count = usize::from(config.channels.max(1));
        let data_sink = Arc::clone(sink);
        let error_sink = Arc::clone(sink);
        device
            .build_input_stream(
                config,
                move |data: &[T], _| {
                    let mono: Vec<_> = data
                        .chunks(channel_count)
                        .map(|frame| {
                            frame
                                .iter()
                                .map(|sample| sample.to_sample::<f32>())
                                .sum::<f32>()
                                / frame.len() as f32
                        })
                        .collect();
                    data_sink.deliver(&mono);
                },
                move |error| error_sink.record_fault(&error.to_string()),
                None,
            )
            .map_err(classify_input_build_error)
    }

    fn build_and_play_sink(
        device: &Device,
        config: &StreamConfig,
        format: SampleFormat,
        sink: &Arc<StreamSink>,
        trace: &mut AudioStartupTrace,
        manager: &LocalRecordingManager,
    ) -> Result<Stream, RecordingError> {
        let stream = match format {
            SampleFormat::I16 => build_sink_stream::<i16>(device, config, sink),
            SampleFormat::U16 => build_sink_stream::<u16>(device, config, sink),
            SampleFormat::F32 => build_sink_stream::<f32>(device, config, sink),
            format => Err(RecordingError::UnsupportedFormat(format)),
        }?;
        trace.mark(AudioStartupStage::StreamBuilt);
        if let Err(error) = stream.play() {
            manager.retire_stream(stream);
            manager.check_release()?;
            return Err(RecordingError::StreamPlay(error.to_string()));
        }
        trace.mark(AudioStartupStage::StreamStarted);
        Ok(stream)
    }

    /// Opens a device and starts a stream that has no recording attached yet.
    ///
    /// The stream collects into the ring from its first block, so the pre-roll
    /// is already there when the user presses.
    fn open_warm_on_device(
        device: &Device,
        label: &str,
        preferred: Option<String>,
        preroll: Duration,
        ring: Arc<Mutex<Preroll>>,
        trace: &mut AudioStartupTrace,
        manager: &LocalRecordingManager,
    ) -> Result<WarmStream, RecordingError> {
        let config = device
            .default_input_config()
            .map_err(|err| RecordingError::StreamConfig(err.to_string()))?;
        let sample_format = config.sample_format();
        let stream_config: StreamConfig = config.into();
        let sample_rate = stream_config.sample_rate.0;
        let channels = cmp::max(stream_config.channels as usize, 1);

        // Size the ring from the real device rate, not a guess: the ring holds a
        // sample count, so the same duration is a different count per device.
        if let Ok(mut ring) = ring.lock() {
            ring.cap = warm_ring_capacity(preroll, sample_rate);
            ring.clear();
        }

        let sink = StreamSink::new(SinkMode::Warm {
            preroll: Arc::clone(&ring),
        });
        sink.set_audio_tap(manager.audio_tap());
        sink.set_sample_rate(sample_rate);
        sink.set_generation(manager.next_sink_generation());
        let stream =
            build_and_play_sink(device, &stream_config, sample_format, &sink, trace, manager)?;

        Ok(WarmStream {
            stream,
            sink,
            preferred,
            sample_rate,
            channels,
            device_label: label.to_string(),
        })
    }

    /// What a warm open is asked for, kept as one value so the host loop does not
    /// grow a parameter per policy.
    struct WarmOpenRequest {
        preroll: Duration,
        /// Narrow the candidates to the microphone the user chose. Resume
        /// recovery sets this, because ranked selection would otherwise reopen
        /// capture on a different device and call that a recovery.
        strict_device: bool,
    }

    /// Opens a warm stream on the best candidate device of one host.
    fn warm_stream_on_host(
        host: &cpal::Host,
        preferred_label: Option<&str>,
        preferred_normalized: Option<&str>,
        ring: Arc<Mutex<Preroll>>,
        request: WarmOpenRequest,
        trace: &mut AudioStartupTrace,
        manager: &LocalRecordingManager,
    ) -> Result<WarmStream, RecordingError> {
        let mut candidates = resolve_input_candidates(host, preferred_normalized, trace);
        if request.strict_device && preferred_normalized.is_some() {
            candidates.retain(|candidate| candidate.matches_preferred);
            if candidates.is_empty() {
                log::warn!(
                    "the selected input device {:?} is not present on host {:?}; not reopening",
                    preferred_label.unwrap_or_default(),
                    host.id()
                );
                return Err(RecordingError::InputDeviceUnavailable);
            }
        }
        let (warm, choice) = first_working_candidate(candidates, |choice| {
            open_warm_on_device(
                &choice.device,
                &choice.label,
                preferred_label.map(str::to_owned),
                request.preroll,
                Arc::clone(&ring),
                trace,
                manager,
            )
        })?;
        log::info!(
            "holding input device '{}' open via host {:?}",
            choice.label,
            host.id()
        );
        Ok(warm)
    }

    /// Opens an input stream on a specific device and starts recording on it.
    ///
    /// The stream is left warm at stop when a hold is configured. A cold start
    /// prepends nothing: the cold sink begins in `Discard` mode, which
    /// keeps nothing, so this recording cannot carry a previous stream's audio
    /// and cannot stay open by accident.
    fn try_start_on_device(
        device: &Device,
        device_name: Option<&str>,
        level_emitter: Option<Arc<LevelEmitter>>,
        chunk_emitter: Option<Arc<ChunkEmitter>>,
        hold: HoldPlan<'_>,
        trace: &mut AudioStartupTrace,
    ) -> Result<ActiveRecording, RecordingError> {
        let label = device_name.unwrap_or(UNKNOWN_DEVICE_LABEL);

        let config = device
            .default_input_config()
            .map_err(|err| RecordingError::StreamConfig(err.to_string()))?;
        let sample_format = config.sample_format();
        let stream_config: StreamConfig = config.into();
        let sample_rate = stream_config.sample_rate.0;
        let channels = cmp::max(stream_config.channels as usize, 1);
        trace.mark(AudioStartupStage::DeviceResolved);

        // The ring has to be ready before the stream starts, not after the
        // recording stops. It was sized only on the warm path, so a cold start
        // left it at zero capacity: nothing accumulated during the recording, and
        // the "leave the stream warm" step handed the next press a ring that
        // could never hold anything. The next recording then started with no
        // pre-roll, and so did every recording after it, which made the setting
        // do nothing at all for anyone who had not turned on keep-ready.
        //
        // Its capacity is a sample count, so it is sized from this device's rate.
        if let Ok(mut ring) = hold.ring.lock() {
            ring.cap = warm_ring_capacity(hold.preroll, sample_rate);
            ring.clear();
        }

        let sink = StreamSink::new(SinkMode::Discard);
        sink.set_audio_tap(hold.manager.audio_tap());
        sink.set_sample_rate(sample_rate);
        sink.set_generation(hold.manager.next_sink_generation());
        let stream = build_and_play_sink(
            device,
            &stream_config,
            sample_format,
            &sink,
            trace,
            hold.manager,
        )?;

        // A cold reopen is a new sink with a new generation, so the wake seed
        // captured on the earlier warm stream is carried across as pre-roll
        // rather than dropped. It is the speech after the wake phrase on the
        // same preferred device, so it belongs in front of this recording. The
        // cold-seed rebase in `seal_capture_audio` maps the stop boundary past
        // the seed. The wake boundary equals the seed origin, so the trim is a
        // no-op that keeps a matching pair for a seed captured mid-phrase.
        let seed_override = hold.manager.take_cold_wake_seed(sample_rate, label);
        // The wake boundary arrives in the previous stream's sample units, so a
        // reopen at a different rate has to express it in the new one.
        let keep_from_sample = seed_override.as_ref().and_then(|seed| {
            hold.keep_from_sample.map(|boundary| {
                crate::voice_activation::resample::scale_sample_position(
                    boundary,
                    seed.source_rate,
                    sample_rate,
                )
            })
        });
        let cold_seed = seed_override.is_some();
        let (buffer, seed_samples) = sink.start_recording_trimmed(
            level_emitter,
            chunk_emitter,
            // Only collect if this stream is going to stay open: a stop that
            // closes the device has no next press to serve, and filling a ring
            // nobody will read is work on the audio thread for nothing.
            hold.hold_after_stop.then(|| Arc::clone(hold.ring)),
            keep_from_sample,
            seed_override.map(|seed| (seed.origin, seed.samples)),
            preroll_capacity(hold.preroll, sample_rate),
        );
        log::info!("started on device '{label}'");
        let buffer_origin = sink.recording_origin();

        Ok(ActiveRecording {
            stream: Some(stream),
            sink: Some(sink),
            preroll_after_stop: warm_ring(hold.ring, hold.hold_after_stop),
            seed_samples,
            buffer_origin,
            cold_seed,
            start: Instant::now(),
            buffer: Some(buffer),
            sample_rate,
            device_label: label.to_string(),
            preferred: device_name.map(str::to_string),
            channels,
        })
    }

    /// Starts recording on the best candidate device of one host.
    ///
    /// Candidates are scored and tried in preference order (preferred match,
    /// then priority, then default-first); the returned label identifies the
    /// device that ended up recording.
    ///
    /// # Errors
    ///
    /// Returns a recording error when no candidate on the host yields a usable
    /// input stream.
    fn start_recording_on_host(
        host: &cpal::Host,
        level_emitter: Option<Arc<LevelEmitter>>,
        chunk_emitter: Option<Arc<ChunkEmitter>>,
        preferred_label: Option<&str>,
        preferred_normalized: Option<&str>,
        hold: HoldPlan<'_>,
        trace: &mut AudioStartupTrace,
    ) -> Result<(ActiveRecording, String), RecordingError> {
        let fallback_preferred = preferred_label.or(preferred_normalized);
        let candidates = resolve_input_candidates(host, preferred_normalized, trace);
        let (active, choice) = first_working_candidate(candidates, |choice| {
            try_start_on_device(
                &choice.device,
                Some(&choice.label),
                level_emitter.clone(),
                chunk_emitter.clone(),
                hold,
                trace,
            )
        })?;
        let label = choice.label;

        if choice.matches_preferred {
            log::info!(
                "using preferred input device '{label}' via host {:?}",
                host.id()
            );
        } else if let Some(preferred) = fallback_preferred {
            log::warn!(
                "preferred input '{preferred}' not available; using '{label}' via host {:?}",
                host.id()
            );
        } else {
            log::info!("using input device '{label}' via host {:?}", host.id());
        }

        Ok((active, label))
    }

    struct DeviceCandidate {
        device: Device,
        /// Human-readable identity used by the UI and by saved preferences.
        label: String,
        priority: u32,
        avoid_reason: Option<String>,
        matches_preferred: bool,
        is_default: bool,
    }

    /// A host device paired with the identity the UI and preferences address it by.
    struct LabelledDevice {
        device: Device,
        name: Option<String>,
        label: String,
        is_default: bool,
    }

    const UNKNOWN_DEVICE_LABEL: &str = "<unknown>";

    /// Lowercases and trims a device name so labels compare and match
    /// case-insensitively.
    fn normalized_name(value: &str) -> String {
        value.trim().to_ascii_lowercase()
    }

    /// The trimmed display name of a device, or `None` when the name cannot be
    /// read or is empty.
    fn device_display_name(device: &Device) -> Option<String> {
        device
            .name()
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }

    /// Suffixes the second and later devices that report the same name, so two
    /// distinct microphones never collapse into one entry. The first device keeps
    /// the bare name, which is what preferences saved before disambiguation hold.
    ///
    /// Ordinal suffixes are assigned by enumeration position, which cpal does
    /// not guarantee across runs or device replugging, so a disambiguated label
    /// is only stable for the lifetime of one enumeration.
    fn disambiguated_label(name: &str, occurrence: usize) -> String {
        if occurrence == 0 {
            name.to_string()
        } else {
            format!("{name} ({})", occurrence + 1)
        }
    }

    /// Enumerates every input device a host exposes, in host order, flagging the
    /// default. cpal has no stable device identity, so devices are kept apart by
    /// enumeration order instead of being merged by name.
    fn labelled_devices_for_host(host: &cpal::Host) -> Vec<LabelledDevice> {
        let default_device = host.default_input_device();
        let default_normalized = default_device
            .as_ref()
            .and_then(device_display_name)
            .map(|name| normalized_name(&name));

        let mut devices: Vec<Device> = host
            .input_devices()
            .map(|devices| devices.collect())
            .unwrap_or_default();

        // The default input is normally part of `input_devices()`. Match it there
        // instead of pushing it separately, so it is never listed twice.
        let mut default_index = default_normalized.as_deref().and_then(|target| {
            devices.iter().position(|device| {
                device_display_name(device)
                    .map(|name| normalized_name(&name))
                    .as_deref()
                    == Some(target)
            })
        });

        // Keep the host default whenever the enumeration found no positional
        // match: either the host does not enumerate its own default, the
        // enumeration failed outright and the default is all we have, or the
        // default has no resolvable display name. Retaining it keeps a recording
        // target available and the default keeps its default-candidate status.
        let default_missing = default_index.is_none();
        if let Some(device) = default_device.filter(|_| default_missing) {
            default_index = Some(devices.len());
            devices.push(device);
        }

        let mut occurrences: HashMap<String, usize> = HashMap::new();
        devices
            .into_iter()
            .enumerate()
            .map(|(index, device)| {
                let name = device_display_name(&device);
                let display = name.as_deref().unwrap_or(UNKNOWN_DEVICE_LABEL);
                let occurrence = occurrences.entry(normalized_name(display)).or_insert(0);
                let label = disambiguated_label(display, *occurrence);
                *occurrence += 1;

                LabelledDevice {
                    device,
                    name,
                    label,
                    is_default: default_index == Some(index),
                }
            })
            .collect()
    }

    /// Resolves a cached device label back to a live `Device` on the given host.
    /// This still enumerates every input device the host exposes, so the cached
    /// path only saves the candidate scoring and the cross-host iteration of the
    /// slow path, not the per-host enumeration itself.
    fn find_device_by_label(host: &cpal::Host, target_label: &str) -> Option<Device> {
        let target = normalized_name(target_label);
        let mut devices = labelled_devices_for_host(host).into_iter().enumerate();
        let found = devices.find(|(_, entry)| normalized_name(&entry.label) == target);
        match found {
            Some((index, entry)) => {
                log::debug!(
                    "resolved label '{target_label}' -> '{}' (index {index}) on host {:?}",
                    entry.label,
                    host.id()
                );
                Some(entry.device)
            }
            None => {
                log::warn!(
                    "cached device label '{target_label}' not found on host {:?}",
                    host.id()
                );
                None
            }
        }
    }

    /// Why the cached device cannot be tried, or `None` when it can.
    ///
    /// `still_present` is whether the host still enumerates a device under that
    /// label; it is passed in rather than looked up so the decision can be
    /// exercised without a host, which is the only way to test the case that
    /// matters — the cached device was unplugged between two dictations.
    ///
    /// Every branch here means "try something else", never "fail the press": a
    /// microphone that moved is a slower dictation, not a broken one.
    fn cached_device_rejection(
        cached: Option<&CachedDeviceInfo>,
        preferred_normalized: Option<&str>,
        still_present: bool,
    ) -> Option<&'static str> {
        let Some(cached) = cached else {
            return Some("nothing recorded yet");
        };
        if cached.preference.as_deref() != preferred_normalized {
            return Some("the preferred device changed");
        }
        if preferred_normalized
            .is_some_and(|preferred| !device_matches_preferred(&cached.device_label, preferred))
        {
            return Some("it is not the preferred device");
        }
        if !still_present {
            return Some("the device is no longer listed");
        }
        None
    }

    /// Whether a device label equals the (already normalized) preferred name.
    fn device_matches_preferred(device_label: &str, preferred_lower: &str) -> bool {
        normalized_name(device_label) == preferred_lower
    }

    /// Scoring for the device the host reports as its default input.
    fn default_device_score(
        device: &Device,
        matches_preferred: bool,
        default_output_name: Option<&str>,
    ) -> (u32, Option<String>) {
        let mut priority = if matches_preferred { 0 } else { 5 };
        let mut avoid_reason = None;

        if should_avoid_input_device(device, default_output_name) {
            avoid_reason = Some("avoiding low-quality default device".to_string());
            if !matches_preferred {
                priority = 300;
            }
        }

        (priority, avoid_reason)
    }

    /// Scoring for the remaining enumerated devices, driven by name heuristics.
    fn enumerated_device_score(
        name: Option<&str>,
        matches_preferred: bool,
    ) -> (u32, Option<String>) {
        let mut priority = if matches_preferred { 0 } else { 100 };
        let mut avoid_reason = None;

        if let Some(label) = name {
            if matches_preferred {
                if name_has_low_quality_keyword(label) {
                    avoid_reason = Some("potential low-quality input".to_string());
                }
            } else if is_builtin_microphone_name(label) {
                priority = 0;
            } else if is_preferred_input_device_name(label) {
                priority = cmp::min(priority, 10);
            } else if name_has_low_quality_keyword(label) {
                priority = cmp::max(priority, 250);
                avoid_reason = Some("potential low-quality input".to_string());
            }
        }

        (priority, avoid_reason)
    }

    /// Builds the scored candidate list for one host: every labelled device
    /// with its priority and avoid-reason, flagging the default and any
    /// preferred match.
    fn device_candidates_for_host(
        host: &cpal::Host,
        default_output_name: Option<&str>,
        preferred_name: Option<&str>,
    ) -> Vec<DeviceCandidate> {
        let preferred_lower = preferred_name.map(normalized_name);

        labelled_devices_for_host(host)
            .into_iter()
            .map(|entry| {
                let LabelledDevice {
                    device,
                    name,
                    label,
                    is_default,
                } = entry;

                let matches_preferred = preferred_lower
                    .as_deref()
                    .is_some_and(|preferred| device_matches_preferred(&label, preferred));

                let (priority, avoid_reason) = if is_default {
                    default_device_score(&device, matches_preferred, default_output_name)
                } else {
                    enumerated_device_score(name.as_deref(), matches_preferred)
                };

                DeviceCandidate {
                    device,
                    label,
                    priority,
                    avoid_reason,
                    matches_preferred,
                    is_default,
                }
            })
            .collect()
    }

    /// Lists input devices across every host, merging duplicate labels and
    /// marking default and cautionary devices. Defaults sort first, then by
    /// case-insensitive label.
    pub fn list_input_devices() -> Vec<InputDeviceDescriptor> {
        // Keyed by the disambiguated label: the same physical device exposed by
        // several hosts still collapses into one row, while two distinct devices
        // reporting the same name stay separate.
        let mut devices: HashMap<String, InputDeviceDescriptor> = HashMap::new();

        for host_id in ordered_host_ids() {
            let host = match cpal::host_from_id(host_id) {
                Ok(value) => value,
                Err(err) => {
                    log::error!("failed to enumerate host {host_id:?}: {err}");
                    continue;
                }
            };

            let default_output_name = host
                .default_output_device()
                .and_then(|device| device.name().ok());

            let candidates =
                device_candidates_for_host(&host, default_output_name.as_deref(), None);

            for candidate in candidates {
                let entry = devices
                    .entry(normalized_name(&candidate.label))
                    .or_insert_with(|| InputDeviceDescriptor {
                        label: candidate.label.clone(),
                        is_default: false,
                        caution: false,
                        bluetooth: super::label_has_low_quality_keyword(&candidate.label),
                    });

                if candidate.avoid_reason.is_some() {
                    entry.caution = true;
                }
                if candidate.is_default {
                    entry.is_default = true;
                }
            }
        }

        let mut list: Vec<_> = devices.into_values().collect();
        list.sort_by(|a, b| {
            b.is_default.cmp(&a.is_default).then_with(|| {
                a.label
                    .to_ascii_lowercase()
                    .cmp(&b.label.to_ascii_lowercase())
            })
        });
        list
    }

    #[cfg(test)]
    mod tests {
        use super::{
            cached_device_rejection, captured_duration, device_matches_preferred,
            disambiguated_label, drain_late_fault, elapsed_gap_is_suspicious,
            is_preferred_input_device_name, order_hosts, preroll_capacity, reported_capture_fault,
            run_ordered, seal_capture_audio, seed_label_for_generation, seed_only_capture,
            take_intent, try_hosts, warm_ring, ActiveRecording, CachedDeviceInfo, ChunkEmitter,
            LocalRecordingManager, PolicyKind, PolicySlots, Preroll, Recorder, RecorderActivity,
            RecordingError, RecordingManager, SinkMode, StreamSink, ThreadBoundWorker, WorkerTask,
            NEVER_DELIVERED_GRACE, STALE_WARM_SILENCE, WARM_FOREVER_MS, WARM_READY_GRACE,
        };
        use crate::platform::audio_stage::{AudioStartupStage, AudioStartupTrace};
        use crate::voice_activation::boundary::KEEP_ALL;
        use std::collections::HashSet;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        /// Delivers a block that is measurably not the very first instant.
        ///
        /// A block delivered in the same instant as the origin stores an elapsed
        /// time of zero, which is the sentinel for "never delivered", so it
        /// cannot be told apart from no block at all.
        fn deliver_after_a_pause(sink: &StreamSink) {
            std::thread::sleep(Duration::from_millis(2));
            sink.deliver(&[0.1]);
            std::thread::sleep(Duration::from_millis(2));
        }

        // ── Pre-roll ring ──────────────────────────────────────────────

        #[cfg(target_os = "linux")]
        include!("audio_alsa_fault_tests.rs");

        #[test]
        fn the_ring_keeps_the_most_recent_audio_and_drops_the_oldest() {
            let mut ring = Preroll::new(4);

            ring.push(&[1.0, 2.0, 3.0]);
            ring.push(&[4.0, 5.0]);

            // The tail is what a press needs: the newest speech is what would
            // otherwise be clipped, so the oldest goes first.
            assert_eq!(ring.drain(), vec![2.0, 3.0, 4.0, 5.0]);
        }

        #[test]
        fn a_block_larger_than_the_ring_keeps_only_its_tail() {
            let mut ring = Preroll::new(3);

            ring.push(&[1.0, 2.0, 3.0, 4.0, 5.0]);

            assert_eq!(ring.drain(), vec![3.0, 4.0, 5.0]);
        }

        #[test]
        fn draining_empties_the_ring() {
            let mut ring = Preroll::new(8);
            ring.push(&[1.0, 2.0]);

            assert_eq!(ring.drain(), vec![1.0, 2.0]);
            // A second drain returning the same audio is how one recording ends
            // up with the previous one's speech at its head.
            assert_eq!(ring.drain(), Vec::<f32>::new());
        }

        #[test]
        fn a_zero_capacity_ring_keeps_nothing() {
            let mut ring = Preroll::new(0);
            ring.push(&[1.0, 2.0, 3.0]);

            assert_eq!(ring.len(), 0);
            assert_eq!(ring.drain(), Vec::<f32>::new());
        }

        #[test]
        fn pre_roll_samples_follow_the_device_rate() {
            // The same duration is a different sample count per device, which is
            // why the ring is sized from the rate rather than a constant.
            assert_eq!(preroll_capacity(Duration::from_millis(500), 16_000), 8_000);
            assert_eq!(preroll_capacity(Duration::from_millis(500), 44_100), 22_050);
            assert_eq!(preroll_capacity(Duration::from_secs(2), 48_000), 96_000);
        }

        #[test]
        fn a_pre_roll_rounds_up_so_a_whole_device_buffer_fits() {
            // 0.333 ms at 44.1 kHz is 14.68 samples. Rounding down gives 14, and
            // the ring is filled a device block at a time: on a 1024-frame device
            // a capacity 14 samples short of a block's worth drops the entire
            // block, which is 21 ms of the speech the user asked to keep. Rounding
            // up costs one sample and never drops a block that fits.
            assert_eq!(preroll_capacity(Duration::from_micros(333), 44_100), 15);
        }

        #[test]
        fn a_ring_keeps_the_newest_audio_rather_than_the_oldest() {
            let mut ring = Preroll::new(10);

            // Eight samples in, then a block of eight that only half fits. The
            // head gives way, because the audio closest to the press is what the
            // pre-roll is for; the part of the new block that fits is kept.
            ring.push(&[1.0; 8]);
            ring.push(&[2.0; 8]);

            let kept = ring.drain();
            assert_eq!(kept.len(), 10);
            assert_eq!(kept.iter().filter(|sample| **sample == 1.0).count(), 2);
            assert_eq!(kept.iter().filter(|sample| **sample == 2.0).count(), 8);
        }

        #[test]
        fn a_block_larger_than_the_ring_keeps_its_tail() {
            let mut ring = Preroll::new(4);
            ring.push(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);

            // The end of the block is the audio closest to the press.
            assert_eq!(ring.drain(), vec![3.0, 4.0, 5.0, 6.0]);
        }

        #[test]
        fn a_zero_length_pre_roll_keeps_nothing_whatever_the_rate() {
            assert_eq!(preroll_capacity(Duration::ZERO, 48_000), 0);
            assert_eq!(preroll_capacity(Duration::ZERO, 0), 0);
        }

        #[test]
        fn a_zero_rate_yields_no_capacity_instead_of_dividing_by_it() {
            assert_eq!(preroll_capacity(Duration::from_secs(1), 0), 0);
        }

        #[test]
        fn the_tap_receives_the_stream_sample_rate_with_every_block() {
            let sink = StreamSink::new(SinkMode::Discard);
            let seen = Arc::new(Mutex::new(Vec::<(usize, u32)>::new()));
            let recorded = Arc::clone(&seen);
            sink.set_audio_tap(Some(Arc::new(
                move |block: &crate::platform::AudioTapBlock| {
                    recorded
                        .lock()
                        .unwrap()
                        .push((block.samples.len(), block.rate));
                },
            )));
            sink.set_sample_rate(48_000);
            sink.deliver(&[0.0; 4]);
            // A device reopen re-points the sink at a new rate. The tap must see
            // the new rate on the next block, not the one it saw first.
            sink.set_sample_rate(44_100);
            sink.deliver(&[0.0; 4]);
            assert_eq!(seen.lock().unwrap().as_slice(), &[(4, 48_000), (4, 44_100)]);
        }

        // ── Cold start isolation ───────────────────────────────────────

        #[test]
        fn a_cold_start_prepends_nothing_from_the_shared_ring() {
            let sink = StreamSink::new(SinkMode::Discard);
            let (seed, count) = sink.start_recording(None, None, None);
            assert_eq!(count, 0);

            // The defect this pins: the warm stream's callback fills the shared
            // ring, so a cold start that drained it put the same speech into two
            // consecutive recordings.
            assert!(seed.lock().unwrap().is_empty());
        }

        #[test]
        fn a_cold_start_does_not_leave_the_device_open_at_stop() {
            let ring = Arc::new(Mutex::new(Preroll::new(0)));

            // A zero-capacity stand-in means the stop path has nothing to resume
            // collecting into, so the stream is retired instead of being held
            // open with no policy behind it.
            assert!(warm_ring(&ring, false).is_none());
            assert!(ring.lock().unwrap().cap == 0);
        }

        #[test]
        fn a_stream_that_never_delivered_is_not_ready() {
            let sink = StreamSink::new(SinkMode::Discard);

            // Freshly opened and nothing yet: inside the grace, so a press that
            // arrives immediately still gets the fast path.
            assert!(!sink.has_delivered());
            assert!(sink.age_of_stream() < WARM_READY_GRACE);

            // The staleness check alone cannot catch this: `silence_for` returns
            // `None` until the first block, which reads as "not stale".
            assert_eq!(sink.silence_for(), None);
            assert!(!sink.has_delivered());
        }

        #[test]
        fn the_first_block_marks_the_stream_as_delivered() {
            let sink = StreamSink::new(SinkMode::Discard);

            sink.deliver(&[0.1]);

            assert!(sink.has_delivered());
            assert!(sink.silence_for().is_some());
        }

        #[test]
        fn the_first_block_wait_reaches_the_startup_summary() {
            // The summary advertises `first_pcm_wait_us`, and before this was
            // wired nothing ever published one: the trace had an accumulator, a
            // callback-side reporter, and no caller feeding either. A number the
            // diagnostics export promises has to be a number something fills.
            let sink = StreamSink::new(SinkMode::Discard);
            assert_eq!(sink.first_pcm_wait(), None, "nothing delivered yet");

            std::thread::sleep(Duration::from_millis(2));
            sink.deliver(&[0.1]);

            let wait = sink.first_pcm_wait().expect("one block arrived");
            assert!(wait >= Duration::from_millis(2));

            let mut trace = AudioStartupTrace::begin();
            trace.mark(AudioStartupStage::StreamStarted);
            trace.note_first_pcm(wait);
            assert_eq!(trace.summary().first_pcm, Some(wait));

            // And it is on the log line, which is where it is actually read.
            let line = trace.summary().log_line("audio-startup");
            assert!(line.contains("first_pcm_wait_us="), "{line}");
        }

        #[test]
        fn a_sink_reports_live_until_it_faults_or_stops() {
            use crate::platform::CaptureHealth;

            let sink = StreamSink::new(SinkMode::Discard);
            assert_eq!(sink.capture_health(), CaptureHealth::Live);

            // A pause is a deliberate silence on a stream that is still open,
            // so the voice worker must not read it as a dead microphone.
            sink.paused.store(true, Ordering::Release);
            assert_eq!(sink.capture_health(), CaptureHealth::Live);
            sink.paused.store(false, Ordering::Release);

            // A transient host error is one the backend recovers from, so the
            // stream stays live and a busy device is not reported as dead.
            let transient = StreamSink::new(SinkMode::Discard);
            transient.record_fault("spuriously returned from alsa::poll()");
            assert_eq!(transient.capture_health(), CaptureHealth::Live);

            // A fatal host error ends the stream, and the sink's own token is
            // what the worker reports instead of a guess.
            let faulted = StreamSink::new(SinkMode::Discard);
            faulted.record_fault("The requested device is no longer available");
            assert_eq!(
                faulted.capture_health(),
                CaptureHealth::Faulted("fatal".to_owned())
            );

            // A stopped sink delivers nothing by design, so it is absent rather
            // than live.
            let stopped = StreamSink::new(SinkMode::Discard);
            stopped.stop_recording(None);
            assert_eq!(stopped.capture_health(), CaptureHealth::Absent);

            // An open stream that delivered and then went silent past the
            // staleness window has stopped delivering. Reporting it as live left
            // the armed worker waiting on a stream that never hands it another
            // block.
            let mut stalled = StreamSink::new(SinkMode::Discard);
            stalled.deliver(&[0.1]);
            Arc::get_mut(&mut stalled).unwrap().born -= STALE_WARM_SILENCE;
            assert_eq!(stalled.capture_health(), CaptureHealth::Stalled);

            // The same silence on a paused stream is deliberate and stays live.
            stalled.paused.store(true, Ordering::Release);
            assert_eq!(stalled.capture_health(), CaptureHealth::Live);

            // A stream that has never delivered a block has no silence to
            // measure, so it stays live while it is still starting up.
            let mut slow = StreamSink::new(SinkMode::Discard);
            assert_eq!(slow.capture_health(), CaptureHealth::Live);
            Arc::get_mut(&mut slow).unwrap().born -= NEVER_DELIVERED_GRACE;
            Arc::get_mut(&mut slow).unwrap().born += STALE_WARM_SILENCE;
            assert_eq!(slow.capture_health(), CaptureHealth::Live);

            // Past the startup grace, an open device that never called back is
            // not slow, it is dead. Without this the worker stays armed forever
            // on a microphone that opened and never delivered PCM.
            let mut dead = StreamSink::new(SinkMode::Discard);
            Arc::get_mut(&mut dead).unwrap().born -= NEVER_DELIVERED_GRACE;
            Arc::get_mut(&mut dead).unwrap().born -= STALE_WARM_SILENCE;
            assert_eq!(dead.capture_health(), CaptureHealth::Stalled);

            // A pause is still the user's decision, even before the first block.
            dead.paused.store(true, Ordering::Release);
            assert_eq!(dead.capture_health(), CaptureHealth::Live);
        }

        #[test]
        fn a_manager_with_no_stream_reports_absent() {
            let manager = LocalRecordingManager::new();
            assert_eq!(
                manager.current_capture_health(),
                crate::platform::CaptureHealth::Absent
            );
        }

        #[test]
        fn a_usable_stream_needs_a_block_or_a_young_origin() {
            // Delivered and recent: usable.
            let fresh = StreamSink::new(SinkMode::Discard);
            std::thread::sleep(Duration::from_millis(2));
            fresh.deliver(&[0.1]);
            assert!(fresh.has_delivered());
            assert!(fresh.silence_for().unwrap() < STALE_WARM_SILENCE);

            // Never delivered and past the grace: not usable, which is the case
            // that used to be adopted and record silence.
            let dead = StreamSink::new(SinkMode::Discard);
            std::thread::sleep(WARM_READY_GRACE + Duration::from_millis(20));
            assert!(!dead.has_delivered());
            assert!(dead.age_of_stream() >= WARM_READY_GRACE);
        }

        /// Delivers `block` repeatedly until the returned flag is set.
        ///
        /// The helper snapshots the delivered count when it starts, so a block
        /// that arrives after that snapshot is what it counts. A writer that
        /// sleeps once before a single block leaves the order to chance under a
        /// loaded runner; a repeated delivery guarantees one lands after the
        /// snapshot without the test proving the order by sleeping.
        fn deliver_repeatedly(
            sink: &Arc<StreamSink>,
            block: &'static [f32],
        ) -> (Arc<AtomicBool>, std::thread::JoinHandle<()>) {
            let sink = Arc::clone(sink);
            let stop = Arc::new(AtomicBool::new(false));
            let flag = Arc::clone(&stop);
            let writer = std::thread::spawn(move || {
                while !flag.load(Ordering::Acquire) {
                    sink.deliver(block);
                    std::thread::sleep(Duration::from_millis(1));
                }
            });
            (stop, writer)
        }

        #[test]
        fn a_callback_that_faulted_does_not_prove_delivery() {
            let clean = StreamSink::new(SinkMode::Discard);
            let (stop, writer) = deliver_repeatedly(&clean, &[0.1]);
            assert!(LocalRecordingManager::warm_delivers_within(
                &clean,
                Duration::from_millis(200)
            ));
            stop.store(true, Ordering::Release);
            writer.join().unwrap();

            // A valid prefix with an invalid tail moves the counter and kills
            // the stream in the same callback, so the increment alone is not
            // proof that the device delivers. The fault is raised before the
            // counter moves again, so the assertion does not depend on the order
            // of the two writes inside one callback.
            let faulted = StreamSink::new(SinkMode::Discard);
            faulted.deliver(&[0.1, f32::NAN]);
            assert!(faulted.fault_token().is_some());
            let (stop, writer) = deliver_repeatedly(&faulted, &[0.1]);
            assert!(!LocalRecordingManager::warm_delivers_within(
                &faulted,
                Duration::from_millis(200)
            ));
            stop.store(true, Ordering::Release);
            writer.join().unwrap();
        }

        #[test]
        fn a_manager_with_nothing_held_is_not_ready() {
            let manager = LocalRecordingManager::new();

            assert!(!manager.has_warm_stream());
            assert!(!manager.warm_is_usable());
            assert!(manager.status_line().contains("ready=false"));
        }

        #[test]
        fn promoting_a_stream_keeps_it_open_without_closing_it() {
            let manager = LocalRecordingManager::new();

            // After a stop under a finite window: the stream is open and a
            // timer is due to close it.
            manager.set_linger(Duration::from_millis(5_000));
            // Stand in for the timer `set_linger` would have scheduled: a
            // generation already out there, waiting to close the stream.
            let scheduled = manager.linger_generation.load(Ordering::SeqCst);
            assert!(manager.status_line().contains("policy=linger-5000ms"));

            manager.promote_to_hold();

            // The policy moved to the hold sentinel...
            assert!(manager.status_line().contains("policy=ready-forever"));
            assert_eq!(manager.linger_ms.load(Ordering::SeqCst), WARM_FOREVER_MS);
            // ...and the scheduled close was invalidated, so the thread that
            // holds `scheduled` sees it is stale and leaves the stream alone.
            assert_ne!(manager.linger_generation.load(Ordering::SeqCst), scheduled);
        }

        #[test]
        fn a_stale_linger_cannot_close_a_stream_opened_after_it_was_armed() {
            // The race the generation check is supposed to prevent, and did not
            // while it was read outside the lock: a timer armed before a close,
            // then the close, then a fresh hold. The timer must not take the new
            // stream.
            //
            // The window is timing-dependent in production, so it is reconstructed
            // here as the two orderings the lock now forces. What is asserted is
            // the rule itself, not the interleaving: a thread holding a stale
            // generation never takes the slot.
            let warm = Arc::new(Mutex::new(None::<u8>));
            let generation = Arc::new(std::sync::atomic::AtomicU64::new(0));

            let armed = generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            // A close, then a hold that puts a stream in the slot.
            generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            *warm.lock().unwrap() = Some(1);

            // The armed thread's own check, under the same lock it would take.
            let took = {
                let mut guard = warm.lock().unwrap();
                if generation.load(std::sync::atomic::Ordering::SeqCst) != armed {
                    None
                } else {
                    guard.take()
                }
            };

            assert_eq!(took, None, "a stale linger must not take the new stream");
            assert_eq!(
                *warm.lock().unwrap(),
                Some(1),
                "the stream the user is holding is still there"
            );
        }

        #[test]
        fn a_current_linger_does_close_the_stream_it_was_armed_for() {
            // The complement: a generation that is still current takes the stream,
            // so the rule above is not simply "never close".
            let warm = Arc::new(Mutex::new(Some(1u8)));
            let generation = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let armed = generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;

            let took = {
                let mut guard = warm.lock().unwrap();
                if generation.load(std::sync::atomic::Ordering::SeqCst) != armed {
                    None
                } else {
                    guard.take()
                }
            };

            assert_eq!(took, Some(1));
            assert_eq!(*warm.lock().unwrap(), None);
        }

        #[test]
        fn promoting_does_not_touch_a_stream_that_is_not_open() {
            let manager = LocalRecordingManager::new();
            manager.promote_to_hold();

            assert!(!manager.has_warm_stream());
            assert!(manager.status_line().contains("ready=false"));
        }

        #[test]
        fn a_cold_start_stays_open_only_when_a_linger_was_configured() {
            let ring = Arc::new(Mutex::new(Preroll::new(0)));

            // `linger_then_close` is what actually closes it; this only decides
            // whether the stop path hands the stream to the warm slot at all.
            assert!(warm_ring(&ring, true).is_some());
        }

        #[test]
        fn a_cold_recording_uses_the_current_handoff_policy() {
            let manager = LocalRecordingManager::default();
            manager.set_preroll(Duration::from_millis(500));
            assert!(manager
                .ring_for_handoff(16_000, manager.linger_millis(), None)
                .is_none());
            manager.promote_to_hold();
            let ring = manager
                .ring_for_handoff(16_000, manager.linger_millis(), None)
                .unwrap();
            assert_eq!(
                ring.lock().unwrap().cap,
                super::warm_ring_capacity(Duration::from_millis(500), 16_000)
            );
            assert!(manager.ring_for_handoff(16_000, 0, None).is_none());
            manager.set_linger_policy(Duration::ZERO);
            assert!(manager
                .ring_for_handoff(16_000, manager.linger_millis(), Some(ring))
                .is_none());
        }

        #[test]
        fn a_handoff_ring_keeps_the_window_and_a_manual_start_trims_it() {
            let manager = LocalRecordingManager::default();
            manager.set_linger_policy(Duration::from_secs(1));
            let collected = Arc::clone(&manager.preroll);
            manager.set_preroll(Duration::from_millis(4));
            assert_eq!(collected.lock().unwrap().cap, 0);

            let held = manager
                .ring_for_handoff(1000, manager.linger_millis(), Some(Arc::clone(&collected)))
                .unwrap();
            assert!(Arc::ptr_eq(&held, &collected));
            assert_eq!(
                held.lock().unwrap().cap,
                super::warm_ring_capacity(Duration::from_millis(4), 1000)
            );
            held.lock().unwrap().push(&[1.0, 2.0, 3.0, 4.0]);
            manager
                .preroll_micros
                .store(2000, std::sync::atomic::Ordering::SeqCst);
            let held = manager
                .ring_for_handoff(1000, manager.linger_millis(), Some(held))
                .unwrap();
            let held = manager
                .ring_for_handoff(1000, manager.linger_millis(), Some(held))
                .unwrap();
            assert_eq!(
                held.lock().unwrap().cap,
                super::warm_ring_capacity(Duration::from_millis(2), 1000)
            );

            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&held),
            });
            let (buffer, count) = sink.start_recording_trimmed(None, None, None, None, None, 2);

            assert_eq!(count, 2);
            assert_eq!(*buffer.lock().unwrap(), vec![3.0, 4.0]);
        }

        #[test]
        fn changing_preroll_while_recording_keeps_the_recent_samples() {
            let manager = LocalRecordingManager::default();
            *manager.inner.lock().unwrap() = Some(ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: Some(Arc::clone(&manager.preroll)),
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: None,
                sample_rate: 1000,
                device_label: String::new(),
                preferred: None,
                channels: 1,
            });
            manager.set_preroll(Duration::from_millis(4));
            manager.preroll.lock().unwrap().push(&[1.0, 2.0, 3.0, 4.0]);
            manager.set_preroll(Duration::from_millis(2));

            // The ring keeps the wake handoff window; a manual press trims it.
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&manager.preroll),
            });
            let (buffer, count) = sink.start_recording_trimmed(None, None, None, None, None, 2);

            assert_eq!(count, 2);
            assert_eq!(*buffer.lock().unwrap(), vec![3.0, 4.0]);
        }

        #[test]
        fn a_material_seed_only_capture_is_incomplete() {
            assert!(seed_only_capture(8000, 8000, Duration::from_secs(3)));
            assert!(!seed_only_capture(8001, 8000, Duration::from_secs(3)));
            assert!(!seed_only_capture(8000, 8000, Duration::from_millis(20)));
            assert!(!seed_only_capture(0, 0, Duration::from_secs(3)));
        }

        #[test]
        fn sealing_without_live_pcm_reports_elapsed_time_without_hiding_failure() {
            let expected = Duration::from_secs(1);
            for seed in [vec![], vec![0.1, 0.2]] {
                let recording = ActiveRecording {
                    stream: None,
                    sink: None,
                    preroll_after_stop: None,
                    seed_samples: seed.len(),
                    buffer_origin: 0,
                    cold_seed: false,
                    start: Instant::now(),
                    buffer: Some(Arc::new(Mutex::new(seed))),
                    sample_rate: 1000,
                    device_label: String::new(),
                    preferred: None,
                    channels: 1,
                };
                let fault = (recording.seed_samples == 0).then(|| "fatal".to_owned());
                let sealed = seal_capture_audio(&recording, fault.clone(), expected, None);
                assert_eq!(sealed.metrics.duration, expected);
                assert_eq!(sealed.metrics.live_duration(), Duration::ZERO);
                assert_eq!(sealed.metrics.capture_fault, fault);
                assert!(sealed.capture_failed);
            }
        }

        #[test]
        fn a_voice_stop_boundary_trims_the_buffer_at_the_mapped_index() {
            let build = |len: usize, origin: u64| ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: origin,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; len]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let expected = Duration::from_secs(1);
            let sealed = seal_capture_audio(&build(1000, 0), None, expected, Some(600));
            assert_eq!(sealed.audio.samples.len(), 600);
            assert_eq!(sealed.audio.trimmed_samples, 400);
            let sealed = seal_capture_audio(&build(1000, 200), None, expected, Some(600));
            assert_eq!(sealed.audio.samples.len(), 400);
            assert_eq!(sealed.audio.trimmed_samples, 600);
            let sealed = seal_capture_audio(&build(1000, 0), None, expected, Some(5_000));
            assert_eq!(sealed.audio.samples.len(), 1000);
            assert_eq!(sealed.audio.trimmed_samples, 0);
            let sealed = seal_capture_audio(&build(1000, 1000), None, expected, Some(600));
            assert_eq!(sealed.audio.samples.len(), 1000);
            assert_eq!(sealed.audio.trimmed_samples, 0);
            let sealed = seal_capture_audio(&build(1000, 0), None, expected, None);
            assert_eq!(sealed.audio.samples.len(), 1000);
            assert_eq!(sealed.audio.trimmed_samples, 0);
        }

        #[test]
        fn a_voice_stop_trims_the_take_without_clearing_the_ring_itself() {
            // The clear moved to `stop_with_handoff`, which knows the ring's
            // absolute count at the moment the sink went warm. The seal alone
            // cannot tell pre-handoff audio from PCM captured after it, so it
            // trims the take and leaves the ring for the handoff to clean.
            let build = |ring: Option<Arc<Mutex<Preroll>>>| ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: ring,
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1000]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let ring = Arc::new(Mutex::new(Preroll::new(64)));
            ring.lock().unwrap().push(&[9.0; 32]);
            let sealed = seal_capture_audio(
                &build(Some(Arc::clone(&ring))),
                None,
                Duration::from_secs(1),
                Some(600),
            );
            assert_eq!(sealed.audio.trimmed_samples, 400);
            assert_eq!(
                ring.lock().unwrap().len(),
                32,
                "the seal must not clear the ring the handoff shares"
            );

            // A manual stop keeps the pre-roll it collected: there is no phrase
            // to remove, and the next press still wants that context.
            let ring = Arc::new(Mutex::new(Preroll::new(64)));
            ring.lock().unwrap().push(&[9.0; 32]);
            let sealed = seal_capture_audio(
                &build(Some(Arc::clone(&ring))),
                None,
                Duration::from_secs(1),
                None,
            );
            assert_eq!(sealed.audio.trimmed_samples, 0);
            assert_eq!(ring.lock().unwrap().len(), 32);
        }

        #[test]
        fn the_handoff_clears_the_stop_phrase_from_the_ring_it_hands_over() {
            // The seal can only clear the ring while the recording still names
            // it. The handoff used to move it out first, so the clear never ran
            // on the real path even though the direct seal test passed.
            // The pending boundary is global, so a parallel test that sets its
            // own would otherwise consume this one.
            let _guard = crate::platform::audio::STOP_BOUNDARY_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let manager = LocalRecordingManager::default();
            manager.set_linger_policy(Duration::from_secs(1));
            manager.set_preroll(Duration::from_millis(64));
            let ring = Arc::clone(&manager.preroll);
            ring.lock().unwrap().push(&[9.0; 32]);
            *manager.inner.lock().unwrap() = Some(ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: Some(Arc::clone(&ring)),
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1000]))),
                sample_rate: 16_000,
                device_label: String::new(),
                preferred: None,
                channels: 1,
            });
            super::super::set_pending_stop_boundary(600, 0);
            let mut sealed = None;
            manager
                .stop_with_handoff(None, |result| sealed = Some(result))
                .expect("stop the take");
            let sealed = sealed.expect("the stop publishes its result");
            assert_eq!(sealed.audio.trimmed_samples, 400);
            assert_eq!(
                ring.lock().unwrap().len(),
                0,
                "the phrase must not survive in the ring the warm stream keeps"
            );
        }

        #[test]
        fn a_stashed_instruction_runs_before_a_later_channel_task() {
            let ran = Arc::new(Mutex::new(Vec::new()));
            let policy: PolicySlots<()> = PolicySlots::new();
            let seed_log = Arc::clone(&ran);
            *policy.slot(PolicyKind::Seed).lock().unwrap() = Some(WorkerTask {
                seq: 5,
                run: Box::new(move |_| seed_log.lock().unwrap().push("seed")),
            });
            let start_log = Arc::clone(&ran);
            let start = WorkerTask {
                seq: 6,
                run: Box::new(move |_| start_log.lock().unwrap().push("start")),
            };
            run_ordered(&(), &policy, start);
            assert_eq!(&*ran.lock().unwrap(), &["seed", "start"]);
        }

        #[test]
        fn a_newer_stashed_instruction_waits_for_the_channel_task() {
            let ran = Arc::new(Mutex::new(Vec::new()));
            let policy: PolicySlots<()> = PolicySlots::new();
            let seed_log = Arc::clone(&ran);
            *policy.slot(PolicyKind::Seed).lock().unwrap() = Some(WorkerTask {
                seq: 7,
                run: Box::new(move |_| seed_log.lock().unwrap().push("seed")),
            });
            let start_log = Arc::clone(&ran);
            let start = WorkerTask {
                seq: 6,
                run: Box::new(move |_| start_log.lock().unwrap().push("start")),
            };
            run_ordered(&(), &policy, start);
            assert_eq!(&*ran.lock().unwrap(), &["start"]);
            // The newer seed stays stashed for the next tick.
            let next = take_intent(policy.slot(PolicyKind::Seed)).expect("the seed is still held");
            (next.run)(&());
            assert_eq!(&*ran.lock().unwrap(), &["start", "seed"]);
        }

        #[test]
        fn clear_before_keeps_samples_pushed_after_the_mark() {
            let mut ring = Preroll::new(4);
            ring.push(&[1.0, 2.0]);
            let mark = ring.total();
            ring.push(&[3.0, 4.0]);
            ring.clear_before(mark);
            assert_eq!(ring.drain(), vec![3.0, 4.0]);
        }

        #[test]
        fn a_voice_stop_keeps_pcm_captured_after_the_handoff() {
            let _guard = crate::platform::audio::STOP_BOUNDARY_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let manager = LocalRecordingManager::default();
            manager.set_linger_policy(Duration::from_secs(1));
            manager.set_preroll(Duration::from_millis(64));
            let sink = StreamSink::new(SinkMode::Discard);
            let (pcm, _) = sink.start_recording(None, None, Some(Arc::clone(&manager.preroll)));
            sink.deliver(&[0.1; 1000]);
            *manager.inner.lock().unwrap() = Some(ActiveRecording {
                stream: None,
                sink: Some(Arc::clone(&sink)),
                preroll_after_stop: Some(Arc::clone(&manager.preroll)),
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(pcm),
                sample_rate: 1000,
                device_label: String::new(),
                preferred: None,
                channels: 1,
            });
            super::super::set_pending_stop_boundary(600, 0);
            manager
                .stop_with_handoff(None, |_| {})
                .expect("stop the take");
            // The warm stream keeps capturing for the next press. Those samples
            // arrived after the handoff and must not be dropped with the phrase.
            sink.deliver(&[0.5; 100]);
            let kept = manager.preroll.lock().unwrap().drain();
            assert!(!kept.is_empty(), "post-handoff PCM must survive the clear");
            assert!(kept
                .iter()
                .all(|sample| (*sample - 0.5).abs() < f32::EPSILON));
        }

        #[test]
        fn a_busy_worker_times_out_without_being_marked_failed() {
            // A local-data wipe must not wait out a device operation that wedged,
            // and a worker that is merely busy must still be usable afterwards.
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let worker = ThreadBoundWorker::new(|| (), |_| {});
            let result = worker.call_timeout(
                move |_| {
                    let _ = blocked.recv();
                },
                Duration::from_millis(20),
            );
            assert!(result.is_err(), "the caller must not wait forever");
            assert!(
                !worker.failed.load(Ordering::SeqCst),
                "a busy worker is not a dead one"
            );
            drop(release);
        }

        #[test]
        fn a_health_query_does_not_replace_a_parked_recovery() {
            // Recovery and health shared the query mailbox. A voice-activation
            // health query landing while the worker was busy replaced the parked
            // recovery, so the wake reported Unavailable and never touched the
            // microphone.
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let ran = Arc::new(Mutex::new(Vec::<&'static str>::new()));
            let worker = ThreadBoundWorker::new(
                {
                    let ran = Arc::clone(&ran);
                    move || ran
                },
                |_| {},
            );
            worker
                .send(move |_| {
                    let _ = blocked.recv();
                })
                .expect("occupy the worker");
            // The channel holds one task. Sending the filler waits until the worker
            // has taken the blocking one, so both submissions below find the
            // channel full and park in their slots.
            worker
                .send(|ran| ran.lock().unwrap().push("filler"))
                .expect("fill the channel");
            let repair = worker.call_repair(
                |ran| {
                    ran.lock().unwrap().push("recovery");
                    "recovered"
                },
                Duration::from_millis(50),
            );
            assert!(
                repair.is_err(),
                "the recovery waits behind the busy worker instead of running"
            );
            let queried = worker.call_timeout(
                |ran| {
                    ran.lock().unwrap().push("health");
                },
                Duration::from_millis(50),
            );
            assert!(queried.is_err(), "the query waits behind the busy worker");
            drop(release);
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                let seen = ran.lock().unwrap().clone();
                if seen.contains(&"health") && seen.contains(&"recovery") {
                    assert_eq!(
                        seen,
                        vec!["filler", "recovery", "health"],
                        "the parked recovery runs before the query"
                    );
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "the recovery must survive the query, saw {seen:?}"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        #[test]
        fn a_timed_query_does_not_replace_a_pending_policy_instruction() {
            // A health query and a release share the queue when the worker is
            // busy. One mailbox meant the query replaced the release, so the
            // worker ran the query and the microphone stayed held.
            let (release, blocked) = std::sync::mpsc::channel::<()>();
            let ran = Arc::new(Mutex::new(Vec::<&'static str>::new()));
            let worker = ThreadBoundWorker::new(
                {
                    let ran = Arc::clone(&ran);
                    move || ran
                },
                |_| {},
            );
            worker
                .send(move |_| {
                    let _ = blocked.recv();
                })
                .expect("occupy the worker");
            worker
                .try_send_policy(PolicyKind::Release, |ran| {
                    ran.lock().unwrap().push("release")
                })
                .expect("queue the release");
            let queried = worker.call_timeout(
                |ran| {
                    ran.lock().unwrap().push("health");
                },
                Duration::from_millis(50),
            );
            assert!(
                queried.is_err(),
                "the query waits behind the busy worker instead of running"
            );
            drop(release);
            // Both the query and the release are applied once the worker is free.
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                let seen = ran.lock().unwrap().clone();
                if seen.contains(&"health") && seen.contains(&"release") {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "the release must survive the query, saw {seen:?}"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        #[test]
        fn a_wedged_worker_cannot_fabricate_a_resume_recovery() {
            // The count answers from the shared atomic, not the worker. A
            // timed-out query used to answer zero, and zero after a proven
            // recovery is a change the voice worker acts on: it would re-arm
            // after a real microphone failure with no proof at all.
            let manager = RecordingManager::new();
            manager
                .worker
                .send(|recorder| {
                    recorder
                        .resume_recoveries
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                })
                .expect("record a proven recovery on the worker");
            let deadline = Instant::now() + Duration::from_secs(2);
            while manager.capture_recovery_generation() != 1 {
                assert!(
                    Instant::now() < deadline,
                    "the worker never recorded the recovery"
                );
                std::thread::sleep(Duration::from_millis(5));
            }

            let (release, blocked) = std::sync::mpsc::channel::<()>();
            manager
                .worker
                .send(move |_| {
                    let _ = blocked.recv();
                })
                .expect("occupy the worker");

            assert_eq!(
                manager.capture_recovery_generation(),
                1,
                "a worker that cannot answer must report the proven count, not zero"
            );
            drop(release);
        }

        #[test]
        fn a_cold_open_seed_rebases_the_stop_boundary_to_the_buffer() {
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 200,
                buffer_origin: 5_000,
                cold_seed: true,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1200]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed = seal_capture_audio(&recording, None, Duration::from_secs(1), Some(600));
            assert_eq!(sealed.audio.samples.len(), 800);
            assert_eq!(sealed.audio.trimmed_samples, 400);
        }

        #[test]
        fn a_cold_open_seed_rebases_a_boundary_past_the_discarded_prefix() {
            // A cold start discards blocks before the recording subscribes, so
            // the tap's stop boundary counts them. The rebase must subtract that
            // prefix, or the trim lands too far into the buffer.
            let sink = StreamSink::new(SinkMode::Discard);
            sink.recording_subscribed_at
                .store(100, std::sync::atomic::Ordering::Release);
            let recording = ActiveRecording {
                stream: None,
                sink: Some(sink),
                preroll_after_stop: None,
                seed_samples: 200,
                buffer_origin: 5_000,
                cold_seed: true,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1200]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed =
                seal_capture_audio(&recording, None, Duration::from_millis(100), Some(600));
            // keep_to 600 minus the 100 discarded samples is 500 live samples;
            // plus the 200-sample seed is 700 into the buffer, absolute 5700.
            assert_eq!(sealed.audio.samples.len(), 700);
            assert_eq!(sealed.audio.trimmed_samples, 500);
        }

        #[test]
        fn a_keep_all_stop_on_a_cold_seed_keeps_the_whole_capture() {
            // A stop with no trim position is `KEEP_ALL`. On a cold-seed buffer
            // the rebase adds the boundary to the buffer origin, so the sentinel
            // must bypass it instead of overflowing and truncating the take.
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 200,
                buffer_origin: 5_000,
                cold_seed: true,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1200]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed =
                seal_capture_audio(&recording, None, Duration::from_millis(100), Some(KEEP_ALL));
            assert_eq!(sealed.audio.trimmed_samples, 0);
            assert_eq!(sealed.audio.samples.len(), 1200);
        }

        #[test]
        fn opening_a_start_leaves_the_active_take_wake_origin() {
            // A start rejected with `AlreadyRecording` must not relabel the take
            // that is already recording, so opening cannot touch the origin.
            let activity = RecorderActivity::default();
            activity.set_wake_origin(Some(1_234));
            activity.opening();
            assert_eq!(activity.wake_origin(), Some(1_234));
            activity.started(Some(16_000));
            assert_eq!(activity.wake_origin(), Some(1_234));
            activity.released();
            assert_eq!(activity.wake_origin(), None);
        }

        #[test]
        fn a_stop_boundary_at_the_buffer_origin_keeps_nothing() {
            // A stop that began with the first retained sample leaves an empty
            // prefix. Equality must trim, not fall through and keep everything.
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: 600,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1f32; 1000]))),
                sample_rate: 16_000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed = seal_capture_audio(&recording, None, Duration::from_secs(1), Some(600));
            assert_eq!(sealed.audio.samples.len(), 0);
            assert_eq!(sealed.audio.trimmed_samples, 1000);
        }

        #[test]
        fn a_material_partial_capture_without_a_host_fault_is_incomplete() {
            // 1.4 s of live PCM in a 6 s dictation with no host error: the
            // samples are preserved, but the take is incomplete.
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1; 1400]))),
                sample_rate: 1000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed = seal_capture_audio(&recording, None, Duration::from_secs(6), None);
            assert_eq!(sealed.audio.samples.len(), 1400);
            assert_eq!(sealed.metrics.capture_fault, None);
            assert!(sealed.capture_failed);

            // Ordinary jitter stays below the gap check and is not marked.
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::new(Mutex::new(vec![0.1; 5900]))),
                sample_rate: 1000,
                device_label: String::default(),
                preferred: None,
                channels: 1,
            };
            let sealed = seal_capture_audio(&recording, None, Duration::from_secs(6), None);
            assert!(!sealed.capture_failed);
        }

        #[test]
        fn a_recovery_stop_leaves_the_next_take_warm_policy_intact() {
            // `stop_with_handoff` takes the process-wide stop boundary. Serialise
            // with the boundary test so this generation-0 sink cannot consume the
            // boundary that test sets.
            let _guard = crate::platform::audio::STOP_BOUNDARY_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let manager = LocalRecordingManager::default();
            manager.set_linger(Duration::from_secs(5));
            let sink = StreamSink::new(SinkMode::Discard);
            let (pcm, _) = sink.start_recording(None, None, None);
            sink.deliver(&[0.1, 0.2]);
            *manager.inner.lock().unwrap() = Some(ActiveRecording {
                stream: None,
                sink: Some(Arc::clone(&sink)),
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(pcm),
                sample_rate: 1000,
                device_label: String::new(),
                preferred: None,
                channels: 1,
            });

            manager
                .stop_with_handoff(Some(Duration::ZERO), |sealed| {
                    assert_eq!(sealed.audio.samples.len(), 2);
                })
                .unwrap();
            assert!(!manager.has_warm_stream());
            assert!(manager.current_linger_deadline().is_none());
            assert_eq!(manager.linger_millis(), 5000);
            assert!(manager.hold_after_stop());
            assert!(manager
                .ring_for_handoff(1000, manager.linger_millis(), None)
                .is_some());
        }

        #[test]
        fn sealing_keeps_the_finite_prefix_and_only_credits_live_samples() {
            let buffer = Arc::new(Mutex::new(vec![0.1, 0.2, 0.3, f32::NAN, 0.4]));
            let recording = ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 2,
                buffer_origin: 0,
                cold_seed: false,
                start: Instant::now(),
                buffer: Some(Arc::clone(&buffer)),
                sample_rate: 1000,
                device_label: String::new(),
                preferred: None,
                channels: 1,
            };

            let sealed = seal_capture_audio(&recording, None, Duration::from_millis(1), None);
            assert_eq!(sealed.audio.samples, vec![0.1, 0.2, 0.3]);
            assert_eq!(sealed.metrics.duration, Duration::from_millis(1));
            assert_eq!(sealed.metrics.size_bytes, 12);
            assert!(sealed.capture_failed);
            assert!(buffer.lock().unwrap().is_empty());
        }

        #[test]
        fn a_hold_hands_back_the_ring_the_stream_was_collecting_into() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));

            let handed = warm_ring(&ring, true).expect("hold should hand the ring back");

            // The same ring, not a copy: the audio captured while warm is what
            // the next press prepends.
            ring.lock().unwrap().push(&[1.0]);
            assert_eq!(handed.lock().unwrap().drain(), vec![1.0]);
        }

        // ── Sink behaviour ─────────────────────────────────────────────

        #[test]
        fn the_warm_sink_collects_without_recording() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });

            sink.deliver(&[0.1, 0.2]);
            sink.deliver(&[0.3]);

            assert_eq!(ring.lock().unwrap().drain(), vec![0.1, 0.2, 0.3]);
        }

        #[test]
        fn a_discarding_sink_keeps_nothing() {
            let sink = StreamSink::new(SinkMode::Discard);

            sink.deliver(&[0.1, 0.2]);

            // Reaching this mode with a recording attached would be a bug, so
            // the assertion is that it is inert rather than that it stores.
            assert!(sink.lock_recording_buffer().is_none());
        }

        #[test]
        fn starting_a_recording_seeds_it_with_the_preroll() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            ring.lock().unwrap().push(&[0.1, 0.2]);

            let (buffer, count) = sink.start_recording(None, None, None);
            assert_eq!(count, 2);
            assert!(ring.lock().unwrap().drain().is_empty());
            sink.deliver(&[0.3]);

            // Pre-press audio first, then live audio, in that order.
            assert_eq!(*buffer.lock().unwrap(), vec![0.1, 0.2, 0.3]);
        }

        #[test]
        fn a_warm_transition_queues_the_entire_ring_before_live_audio() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&[0.1]);
            let weak_sink = Arc::downgrade(&sink);
            let chunks = Arc::new(Mutex::new(Vec::new()));
            let callback_chunks = Arc::clone(&chunks);
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                if offset == 0 {
                    let sink = weak_sink.upgrade().unwrap();
                    assert!(matches!(*sink.lock(), SinkMode::Recording { .. }));
                }
                callback_chunks.lock().unwrap().push((chunk, offset));
            }));

            sink.deliver(&[0.2]);
            let (buffer, count) = sink.start_recording(None, Some(Arc::clone(&emitter)), None);
            sink.deliver(&[0.3]);
            emitter.flush();

            assert_eq!(count, 2);
            assert!(ring.lock().unwrap().drain().is_empty());
            assert_eq!(
                *chunks.lock().unwrap(),
                vec![(vec![0.1, 0.2], 0), (vec![0.3], 2)]
            );
            assert_eq!(*buffer.lock().unwrap(), vec![0.1, 0.2, 0.3]);
        }

        #[test]
        fn a_warm_transition_trims_the_seed_before_the_chunk_callback() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&[0.1, 0.2, 0.3]);
            let chunks = Arc::new(Mutex::new(Vec::new()));
            let callback_chunks = Arc::clone(&chunks);
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                callback_chunks.lock().unwrap().push((chunk, offset));
            }));

            let (buffer, count) = sink.start_recording_trimmed(
                None,
                Some(Arc::clone(&emitter)),
                None,
                Some(2),
                None,
                usize::MAX,
            );
            emitter.flush();

            assert_eq!(count, 1, "the trimmed prefix is not part of the take");
            assert_eq!(sink.recording_origin(), 2);
            assert_eq!(
                *chunks.lock().unwrap(),
                vec![(vec![0.3], 0)],
                "a streaming consumer never receives the start phrase"
            );
            assert_eq!(*buffer.lock().unwrap(), vec![0.3]);
        }

        #[test]
        fn a_wake_seed_start_keeps_the_warm_preroll_after_the_seed() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&[0.1, 0.2, 0.3, 0.4]);

            let (buffer, count) = sink.start_recording_trimmed(
                None,
                None,
                None,
                None,
                Some((1, vec![0.2])),
                usize::MAX,
            );

            assert_eq!(
                count, 3,
                "the seed and the pre-roll tail are both pre-press"
            );
            assert_eq!(sink.recording_origin(), 1);
            assert_eq!(*buffer.lock().unwrap(), vec![0.2, 0.3, 0.4]);
        }

        #[test]
        fn a_seed_that_ends_before_the_warm_tail_keeps_the_timeline_aligned() {
            // The ring only holds the last two blocks, so the seed ends before
            // the tail begins. The missing samples are unrecoverable, but the
            // buffer must still cover the elapsed span or every later stop
            // position shifts against the recording.
            let ring = Arc::new(Mutex::new(Preroll::new(2)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&[0.1, 0.2, 0.3, 0.4]);

            let (buffer, count) = sink.start_recording_trimmed(
                None,
                None,
                None,
                None,
                Some((0, vec![0.2])),
                usize::MAX,
            );

            assert_eq!(count, 4, "one seed, one silence, two tail samples");
            assert_eq!(sink.recording_origin(), 0);
            assert_eq!(*buffer.lock().unwrap(), vec![0.2, 0.0, 0.3, 0.4]);
        }

        #[test]
        fn a_warm_ring_covers_the_wake_handoff_window() {
            let rate = 48_000;
            let requested = Duration::from_millis(500);
            let cap = super::warm_ring_capacity(requested, rate);

            assert_eq!(
                cap,
                preroll_capacity(Duration::from_secs_f32(super::WARM_HANDOFF_SECONDS), rate),
                "the warm ring keeps the audio from while the sidecar runs"
            );
            assert!(
                cap > preroll_capacity(requested, rate),
                "the handoff window is larger than the configured pre-roll"
            );

            let larger = Duration::from_secs(40);
            assert_eq!(
                super::warm_ring_capacity(larger, rate),
                preroll_capacity(larger, rate),
                "a pre-roll larger than the handoff window is not truncated"
            );
        }

        #[test]
        fn a_manual_start_trims_the_larger_ring_to_the_configured_preroll() {
            let ring = Arc::new(Mutex::new(Preroll::new(100)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&vec![0.5; 100]);

            let (buffer, count) = sink.start_recording_trimmed(None, None, None, None, None, 48);

            assert_eq!(count, 48, "the configured pre-roll is 48 samples");
            assert_eq!(sink.recording_origin(), 52);
            assert_eq!(buffer.lock().unwrap().len(), 48);
        }

        #[test]
        fn a_recording_fills_the_ring_that_becomes_the_next_presses_preroll() {
            // The defect this pins: the callback only filled the ring while
            // nothing was recording, so the ring a held stream left behind was
            // always empty. The first warm press after a cold start therefore
            // began with no pre-roll, and the setting did nothing in the case it
            // exists for -- someone dictating repeatedly without keep-ready on.
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Discard);

            sink.start_recording(None, None, Some(Arc::clone(&ring)));
            sink.deliver(&[1.0, 2.0, 3.0]);
            sink.deliver(&[4.0, 5.0]);

            assert_eq!(
                ring.lock().unwrap().drain(),
                vec![1.0, 2.0, 3.0, 4.0, 5.0],
                "the captured audio is what the next press starts with"
            );
        }

        #[test]
        fn a_recording_with_no_ring_collects_nothing_for_the_next_press() {
            // A stream that closes at stop has no next press to serve, so the
            // audio thread must not be asked to keep a tail for one.
            let sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, None, None);

            sink.deliver(&[1.0, 2.0]);

            // Nothing to assert on the ring, so the assertion is that the path is
            // safe: the samples still reach the recording's own buffer.
            let buffer = match &*sink.lock() {
                SinkMode::Recording { buffer, .. } => Arc::clone(buffer),
                _ => panic!("still recording"),
            };
            assert_eq!(buffer.lock().unwrap().as_slice(), &[1.0, 2.0]);
        }

        #[test]
        fn stopping_a_recording_returns_its_chunk_emitter_to_flush() {
            let emitter = ChunkEmitter::new(Arc::new(|_, _| {}));
            let sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, Some(Arc::clone(&emitter)), None);

            let returned = sink.stop_recording(Some(Arc::new(Mutex::new(Preroll::new(4)))));

            assert!(returned.emitter.is_some());
            assert!(!returned.was_paused);
        }

        #[test]
        fn stopping_without_a_ring_discards_captured_audio() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, None, None);

            sink.stop_recording(None);

            assert!(matches!(*sink.lock(), SinkMode::Discard));
        }

        #[test]
        fn stopping_hands_the_stream_back_to_the_preroll() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, None, None);

            sink.stop_recording(Some(Arc::clone(&ring)));
            sink.deliver(&[0.5]);

            assert_eq!(ring.lock().unwrap().drain(), vec![0.5]);
        }

        #[test]
        fn a_released_warm_sink_never_refills_a_cleared_ring() {
            let ring = Arc::new(Mutex::new(Preroll::new(8)));
            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&ring),
            });
            sink.deliver(&[0.1]);
            sink.stop_recording(None);
            ring.lock().unwrap().clear();
            sink.deliver(&[0.2]);
            assert!(ring.lock().unwrap().drain().is_empty());
        }

        // ── Staleness ──────────────────────────────────────────────────

        #[test]
        fn a_sink_that_never_delivered_reports_no_silence_figure() {
            let sink = StreamSink::new(SinkMode::Discard);

            // `None` is "nothing ever arrived", which is a stream that failed to
            // start, not one that has been quiet for a while.
            assert_eq!(sink.silence_for(), None);
        }

        #[test]
        fn a_stream_that_went_quiet_reads_as_stale() {
            let sink = StreamSink::new(SinkMode::Discard);
            deliver_after_a_pause(&sink);

            let silence = sink.silence_for().expect("a delivered block is a figure");

            // The window decides, not this: what matters is that a sink with a
            // block in its past reports a growing silence rather than `None`,
            // and that the figure is measured from the block rather than from
            // the sink's creation.
            assert!(silence > Duration::ZERO, "{silence:?}");
            assert!(silence < Duration::from_secs(5), "{silence:?}");
        }

        #[test]
        fn a_paused_stream_does_not_read_as_dead() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.deliver(&[0.1]);

            // A paused device delivers nothing on purpose, and the staleness
            // check must not treat that as a vanished device and reopen cold.
            sink.set_paused(true);
            assert_eq!(sink.silence_for(), None);
        }

        #[test]
        fn only_a_released_sink_suppresses_the_silence_check() {
            let sink = StreamSink::new(SinkMode::Discard);
            deliver_after_a_pause(&sink);

            sink.stop_recording(None);
            assert_eq!(sink.silence_for(), None);
        }

        #[test]
        fn a_held_stream_can_go_stale_without_any_callback_after_stop() {
            let mut sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, None, None);
            deliver_after_a_pause(&sink);
            sink.stop_recording(Some(Arc::new(Mutex::new(Preroll::new(8)))));
            let silence = sink
                .silence_for()
                .expect("warm handoff keeps the callback clock live");
            assert!(silence < STALE_WARM_SILENCE);

            // Age the monotonic clock without asking the device for another block.
            Arc::get_mut(&mut sink).unwrap().born -= STALE_WARM_SILENCE;
            assert!(sink.silence_for().unwrap() >= STALE_WARM_SILENCE);
        }

        #[test]
        fn a_paused_hold_gets_a_fresh_window_but_can_still_go_stale() {
            let mut sink = StreamSink::new(SinkMode::Discard);
            sink.start_recording(None, None, None);
            deliver_after_a_pause(&sink);
            sink.set_paused(true);
            Arc::get_mut(&mut sink).unwrap().born -= STALE_WARM_SILENCE;
            sink.stop_recording(Some(Arc::new(Mutex::new(Preroll::new(8)))));
            assert!(sink.silence_for().unwrap() < STALE_WARM_SILENCE);

            Arc::get_mut(&mut sink).unwrap().born -= STALE_WARM_SILENCE;
            assert!(sink.silence_for().unwrap() >= STALE_WARM_SILENCE);
        }

        #[test]
        fn a_stop_clears_the_pause_so_the_hold_is_not_left_asleep() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            assert!(sink.is_paused());

            // The stop path reads this to decide whether the stream it is about
            // to leave warm has to be resumed. A stale `true` would make it
            // resume a stream that is already running, and a stale `false` would
            // leave the hold asleep and force a cold reopen on the next press.
            sink.stop_recording(Some(Arc::new(Mutex::new(Preroll::new(8)))));
            assert!(!sink.is_paused());
        }

        #[test]
        fn a_fresh_recording_clears_the_stopped_and_paused_flags() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            sink.stop_recording(None);
            sink.start_recording(None, None, None);
            deliver_after_a_pause(&sink);

            // Nothing may leak from the previous recording into the staleness
            // verdict for this one.
            assert!(sink.silence_for().is_some());
        }

        #[test]
        fn resuming_a_paused_stream_clears_the_stopped_flag() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.stop_recording(None);
            sink.set_paused(false);
            deliver_after_a_pause(&sink);

            assert!(sink.silence_for().is_some());
        }

        // ── Capture faults ─────────────────────────────────────────────

        #[test]
        fn a_fatal_fault_is_recorded_and_named() {
            let sink = StreamSink::new(SinkMode::Discard);

            sink.record_fault(
                "The requested device is no longer available. For example, it has been unplugged.",
            );

            // The token is what the stop path writes into the metrics, so it has
            // to be the classifier's own word rather than a copy of the message.
            assert_eq!(sink.fault_token(), Some("fatal"));
        }

        #[test]
        fn a_fault_reported_after_the_stop_is_still_reported_for_that_recording() {
            let sink = StreamSink::new(SinkMode::Discard);
            let whole = Duration::from_millis(6_000);
            let short = Duration::from_millis(1_400);

            // The host reports the device gone on its own thread, after the stop
            // has already read the token. Nothing has been recorded yet, so the
            // drain is what finds it.
            assert_eq!(sink.fault_token(), None);

            std::thread::scope(|scope| {
                scope.spawn(|| {
                    std::thread::sleep(Duration::from_millis(10));
                    sink.record_fault(
                        "The requested device is no longer available. For example, it has been unplugged.",
                    );
                });
                let drained = drain_late_fault(&sink, None, short, whole);
                assert_eq!(
                    drained.as_deref(),
                    Some("fatal"),
                    "a fault arriving inside the bounded wait must reach this recording"
                );
            });
        }

        #[test]
        fn a_whole_recording_does_not_wait_for_a_fault_that_could_not_matter() {
            // The wait is only paid where it can change what the user is told. A
            // recording that captured everything is never reported as shortened,
            // so blocking the stop for it would be pure latency on the common
            // path -- and keep-ready means that path runs after every dictation.
            let sink = StreamSink::new(SinkMode::Discard);
            let whole = Duration::from_millis(6_000);

            // Deliberately not a wall-clock assertion. The first version of this
            // test measured `elapsed()` against the poll interval, which passes
            // on an idle machine and flakes on a loaded runner: 5 ms is within
            // scheduling noise, and a test that fails for that reason gets
            // disabled rather than fixed. The question worth asking is whether
            // the wait is *entered* at all, and that is answered by the sink
            // staying untouched -- the drain below only ever sleeps after a read,
            // so a read count of zero proves no read and no sleep happened.
            let drained = drain_late_fault(&sink, None, whole, whole);

            assert_eq!(drained, None);
            assert_eq!(
                sink.fault_reads(),
                0,
                "a whole recording read the fault token, which means it paid the bounded wait for a fault that could not be reported"
            );
        }

        #[test]
        fn a_transient_fault_is_logged_but_never_recorded() {
            let sink = StreamSink::new(SinkMode::Discard);

            // This is the message PipeWire's ALSA plugin produces several times
            // a second on a perfectly working device. Recording it would retire
            // the stream on the next press and rebuild it forever.
            sink.record_fault(
                "A backend-specific error has occurred: `alsa::poll()` spuriously returned",
            );
            sink.record_fault("xrun (buffer over or under run)");
            sink.record_fault("Resource temporarily unavailable (os error 11)");

            assert_eq!(sink.fault_token(), None);
        }

        #[test]
        fn the_first_fatal_fault_wins() {
            let sink = StreamSink::new(SinkMode::Discard);

            sink.record_fault("the device associated with the stream is no longer available");
            // A second error from a backend that is already dead says nothing
            // new, and overwriting the token would lose when it first died.
            sink.record_fault("something else entirely");

            assert_eq!(sink.fault_token(), Some("fatal"));
        }

        #[test]
        fn a_faulted_stream_is_never_usable_however_recently_it_delivered() {
            let sink = StreamSink::new(SinkMode::Discard);
            std::thread::sleep(Duration::from_millis(2));
            sink.deliver(&[0.1]);
            // Fresh and delivered: without the fault check this is exactly the
            // stream the warm path would adopt.
            assert_eq!(
                sink.silence_for().map(|s| s < STALE_WARM_SILENCE),
                Some(true)
            );

            sink.record_fault("Stream Invalidated");

            assert_eq!(
                sink.fault_token(),
                Some("fatal"),
                "the token must name the fault rather than the staleness verdict"
            );
        }

        #[test]
        fn a_faulted_stream_is_rejected_for_a_press_naming_the_fault() {
            // The verdict `WarmStream::is_usable` reads, driven directly: the
            // handle itself needs a real cpal stream, but the decision is a
            // function of this sink.
            let sink = StreamSink::new(SinkMode::Discard);
            std::thread::sleep(Duration::from_millis(2));
            sink.deliver(&[0.1]);

            sink.record_fault("the device associated with the stream is no longer available");

            assert_eq!(sink.fault_token(), Some("fatal"));
            // A stale-but-recovering stream and a dead one are different
            // verdicts, and the log has to be able to tell them apart: this one
            // has just delivered a block, so only the fault can explain a
            // rejection.
            assert!(sink
                .silence_for()
                .map(|silence| silence < STALE_WARM_SILENCE)
                .unwrap_or(false));
        }

        #[test]
        fn an_error_storm_does_not_change_the_fault_it_records() {
            let sink = StreamSink::new(SinkMode::Discard);

            // cpal's ALSA worker polls a POLLERR device and calls the error
            // callback on every iteration, so this is hundreds of calls a
            // second on a device that is already gone.
            for _ in 0..1_000 {
                sink.record_fault("`alsa::poll()` returned POLLERR: no such device");
            }

            assert_eq!(sink.fault_token(), Some("fatal"));
        }

        #[test]
        fn a_fault_token_survives_a_restart_of_the_recording() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.record_fault("the device associated with the stream is no longer available");

            sink.start_recording(None, None, None);

            // The host declared this *device* gone, not just this recording, so
            // a new recording on the same dead stream must not look healthy.
            assert_eq!(sink.fault_token(), Some("fatal"));
        }

        // ── Pause accounting ───────────────────────────────────────────

        #[test]
        fn a_paused_recording_does_not_pause_time_count_against_capture() {
            let sink = StreamSink::new(SinkMode::Discard);
            std::thread::sleep(Duration::from_millis(2));
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(30));
            let paused = sink.paused_for();
            sink.set_paused(false);

            // The whole point of the figure: a pause the user asked for is not
            // audio the stream failed to deliver.
            assert!(
                paused >= Duration::from_millis(25),
                "paused_for was {paused:?}"
            );
            assert!(
                sink.paused_for() >= Duration::from_millis(25),
                "a closed interval is still counted"
            );
        }

        #[test]
        fn a_second_pause_does_not_restart_the_first_interval() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(20));
            // A repeat call from a resumed-then-paused path must not lose the
            // stretch already spent paused.
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(10));
            sink.set_paused(false);

            assert!(sink.paused_for() >= Duration::from_millis(28));
        }

        #[test]
        fn resuming_twice_counts_the_pause_once() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(15));
            sink.set_paused(false);
            let after_first = sink.paused_for();
            sink.set_paused(false);

            // Folding the same interval in twice would inflate the figure and
            // hide a real gap of the same length.
            assert_eq!(sink.paused_for(), after_first);
        }

        #[test]
        fn a_pause_open_at_stop_is_counted_when_the_stop_closes_it() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(15));

            sink.stop_recording(None);

            // Stopping clears the flag, so if the stop did not close the
            // interval the figure would silently be zero afterwards.
            assert!(sink.paused_for() >= Duration::from_millis(12));
        }

        #[test]
        fn a_stopped_stream_says_whether_it_was_paused_before_it_forgot() {
            let paused = StreamSink::new(SinkMode::Discard);
            paused.set_paused(true);

            let outcome = paused.stop_recording(None);

            // The defect this pins: the stop clears the pause flag, so the caller
            // that asked the sink afterwards was always told "not paused" and
            // skipped the resume. The answer has to travel back with the stop.
            assert!(outcome.was_paused);
            assert!(!paused.is_paused());

            let running = StreamSink::new(SinkMode::Discard);
            assert!(!running.stop_recording(None).was_paused);
        }

        #[test]
        fn a_stop_after_a_resume_does_not_claim_the_stream_was_paused() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            sink.set_paused(false);

            // A stale `true` would make the stop path resume a stream that is
            // already running.
            assert!(!sink.stop_recording(None).was_paused);
        }

        #[test]
        fn a_new_recording_starts_with_no_paused_time() {
            let sink = StreamSink::new(SinkMode::Discard);
            sink.set_paused(true);
            std::thread::sleep(Duration::from_millis(15));
            sink.stop_recording(None);
            assert!(sink.paused_for() > Duration::ZERO);

            sink.start_recording(None, None, None);

            // The sink outlives the recording. A carried-over total would be
            // subtracted from a recording that never paused.
            assert_eq!(sink.paused_for(), Duration::ZERO);
        }

        // ── Reported length vs captured length ─────────────────────────

        #[test]
        fn a_gap_under_the_tolerance_is_not_suspicious() {
            // Buffer quantisation and the wall clock starting before the first
            // block always leave a small gap; reporting it would make every
            // healthy recording look like a failure.
            assert!(!elapsed_gap_is_suspicious(
                Duration::from_millis(3_900),
                Duration::from_millis(4_100)
            ));
            assert!(!elapsed_gap_is_suspicious(
                Duration::from_millis(1_000),
                Duration::from_millis(1_000)
            ));
        }

        #[test]
        fn a_recording_that_lost_a_tenth_of_its_length_is_suspicious() {
            assert!(elapsed_gap_is_suspicious(
                Duration::from_millis(1_400),
                Duration::from_secs(6)
            ));
            assert!(elapsed_gap_is_suspicious(
                Duration::from_millis(0),
                Duration::from_secs(3)
            ));
        }

        #[test]
        fn captured_audio_longer_than_the_wall_clock_is_not_a_gap() {
            // A pre-roll seed can make the sample count longer than the time
            // this recording was open. That is an artefact of the seed, not a
            // capture fault, and a subtraction here would underflow.
            assert!(!elapsed_gap_is_suspicious(
                Duration::from_secs(3),
                Duration::from_secs(2)
            ));
        }

        // ── Host ordering and fallback ─────────────────────────────────

        /// A stand-in host identity.
        ///
        /// `cpal::HostId` only has the variants this build enables, and a test
        /// that needs two of them cannot name a second on a single-host build.
        /// The loops are generic over the identity, so a plain number serves and
        /// the same rule is exercised on every platform.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        enum FakeHost {
            First,
            Second,
        }

        // ── Cached device ──────────────────────────────────────────────

        #[test]
        fn a_cached_device_that_is_no_longer_listed_falls_through_to_scoring() {
            let cached = CachedDeviceInfo {
                confirmed: true,
                host_id: cpal::default_host().id(),
                preference: None,
                device_label: "Samson Q2U".to_string(),
            };

            // Row 35: a USB microphone unplugged between two dictations. The
            // press must not fail on the stale cache — it must score the devices
            // that are there now.
            assert_eq!(
                cached_device_rejection(Some(&cached), None, false),
                Some("the device is no longer listed")
            );
        }

        #[test]
        fn a_cached_device_that_is_still_listed_is_tried() {
            let cached = CachedDeviceInfo {
                confirmed: true,
                host_id: cpal::default_host().id(),
                preference: None,
                device_label: "Samson Q2U".to_string(),
            };

            assert_eq!(cached_device_rejection(Some(&cached), None, true), None);
        }

        #[test]
        fn a_cached_device_that_is_not_the_preference_is_not_tried() {
            let cached = CachedDeviceInfo {
                confirmed: true,
                host_id: cpal::default_host().id(),
                preference: None,
                device_label: "Samson Q2U".to_string(),
            };

            // The user chose another microphone since; using the cached one
            // would record the wrong device and look like the setting was
            // ignored.
            assert_eq!(
                cached_device_rejection(Some(&cached), Some("macbook pro microphone"), true),
                Some("the preferred device changed")
            );
        }

        #[test]
        fn an_empty_cache_has_nothing_to_try() {
            assert_eq!(
                cached_device_rejection(None, None, true),
                Some("nothing recorded yet")
            );
        }

        #[test]
        fn the_default_host_is_tried_first() {
            let available = [FakeHost::First, FakeHost::Second];

            assert_eq!(
                order_hosts(FakeHost::Second, &available),
                vec![FakeHost::Second, FakeHost::First]
            );
        }

        #[test]
        fn a_default_host_missing_from_the_available_list_is_still_tried() {
            // cpal's `available_hosts` is not guaranteed to contain the default,
            // and a press must not skip the host the platform actually uses.
            let ordered = order_hosts(FakeHost::First, &[]);

            assert_eq!(ordered, vec![FakeHost::First]);
        }

        #[test]
        fn a_host_listed_twice_is_only_tried_once() {
            let ordered = order_hosts(FakeHost::First, &[FakeHost::First, FakeHost::Second]);

            // Opening the same host twice is a second device open on every
            // press for nothing.
            assert_eq!(ordered, vec![FakeHost::First, FakeHost::Second]);
        }

        #[test]
        fn the_second_host_is_tried_when_the_first_one_fails() {
            let hosts = [FakeHost::First, FakeHost::Second];
            let mut attempted = Vec::new();

            let result = try_hosts(&hosts, Ok::<FakeHost, RecordingError>, |id| {
                attempted.push(*id);
                if *id == FakeHost::First {
                    Err(RecordingError::InputDeviceUnavailable)
                } else {
                    Ok("from the second host")
                }
            });

            // The defect this pins: a loop that returned the first error would
            // report "no input device" on a machine whose second host works.
            assert_eq!(
                result.ok().map(|(value, _)| value),
                Some("from the second host")
            );
            assert_eq!(attempted, vec![FakeHost::First, FakeHost::Second]);
        }

        #[test]
        fn a_host_that_will_not_load_is_skipped_rather_than_fatal() {
            let hosts = [FakeHost::First, FakeHost::Second];

            let result = try_hosts(
                &hosts,
                |id| {
                    if id == FakeHost::First {
                        Err(RecordingError::StreamBuild("pulse not running".to_string()))
                    } else {
                        Ok(id)
                    }
                },
                |_| Ok("found"),
            );

            assert_eq!(result.ok().map(|(value, _)| value), Some("found"));
        }

        #[test]
        fn a_host_that_will_not_load_does_not_become_the_reported_error() {
            // The regression this pins: a host that refuses to load is a build's
            // own backend problem, not something the user can act on, so its
            // "stream build: ..." message must not replace the "no input
            // device" that the UI classifies into the microphone guidance.
            let hosts = [FakeHost::First];

            let err = try_hosts(
                &hosts,
                |_| {
                    Err::<FakeHost, _>(RecordingError::StreamBuild("pulse not running".to_string()))
                },
                |_| Ok("unreachable"),
            )
            .unwrap_err();

            assert!(matches!(err, RecordingError::InputDeviceUnavailable));
            assert_eq!(err.to_string(), "no input device");
        }

        #[test]
        fn a_stream_failure_still_wins_over_a_host_that_will_not_load() {
            // The other half: a host that did load and then could not open the
            // device has the actionable message, and it must survive a
            // neighbouring host failing to load afterwards.
            let hosts = [FakeHost::First, FakeHost::Second];

            let err = try_hosts(
                &hosts,
                |id| {
                    if id == FakeHost::First {
                        Ok(id)
                    } else {
                        Err(RecordingError::StreamBuild("pulse not running".to_string()))
                    }
                },
                |_| Err::<&str, _>(RecordingError::StreamBuild("device busy".to_string())),
            )
            .unwrap_err();

            assert_eq!(err.to_string(), "stream build: device busy");
        }

        #[test]
        fn a_fault_that_lost_no_audio_is_not_reported() {
            let whole = Duration::from_millis(6_000);
            // A complete recording with a late error callback: nothing to say.
            assert_eq!(
                reported_capture_fault(
                    Some("fatal".to_string()),
                    whole,
                    whole + Duration::from_millis(120)
                ),
                None
            );
            // A real death partway through: reported, and with the token intact.
            assert_eq!(
                reported_capture_fault(
                    Some("fatal".to_string()),
                    Duration::from_millis(1_400),
                    whole
                ),
                Some("fatal".to_string())
            );
            // A death near the end of a long dictation is still a death. The
            // relative suspicion test would have hidden this one: five seconds
            // out of sixty is under its tenth.
            assert_eq!(
                reported_capture_fault(
                    Some("fatal".to_string()),
                    Duration::from_secs(55),
                    Duration::from_secs(60)
                ),
                Some("fatal".to_string())
            );
            // One buffer in flight is not a shortened recording.
            assert_eq!(
                reported_capture_fault(
                    Some("fatal".to_string()),
                    Duration::from_millis(5_900),
                    whole
                ),
                None
            );
            // No fault at all stays no fault, however short the recording.
            assert_eq!(
                reported_capture_fault(None, Duration::from_millis(10), whole),
                None
            );
        }

        #[test]
        fn captured_duration_excludes_the_audio_recorded_before_the_press() {
            // 48 kHz, two seconds of pre-roll (96000 samples) plus half a second
            // of real recording (24000). The recording is half a second long.
            let duration = captured_duration(96_000 + 24_000, 96_000, 48_000)
                .expect("audio recorded after the press is a duration");
            assert_eq!(duration, Duration::from_millis(500));
        }

        #[test]
        fn a_seeded_recording_that_captured_nothing_has_no_sample_duration() {
            // The case the seed used to hide: the buffer holds two seconds of
            // pre-press audio and nothing else, so the press captured nothing.
            assert_eq!(captured_duration(96_000, 96_000, 48_000), None);
        }

        #[test]
        fn the_preroll_seed_cannot_mask_a_lost_capture() {
            // The defect this pins, end to end. A warm press seeds two seconds of
            // pre-roll, the stream then dies immediately, and the press was open
            // for six seconds. Counting every sample would report a two-second
            // recording for a six-second press, which the gap test would then flag
            // as ordinary slowness; the fault the sink reported would be dropped.
            let expected = Duration::from_secs(6);
            let seed = 96_000;
            let sample_rate = 48_000;

            let naive = Duration::from_secs(2);
            assert!(
                reported_capture_fault(Some("the device was removed".into()), naive, expected)
                    .is_some(),
                "a two-second seed still leaves a four-second gap, so the fault survives"
            );

            // And the honest figure is that nothing was captured after the press.
            assert_eq!(captured_duration(seed, seed, sample_rate), None);
            let honest = captured_duration(seed, seed, sample_rate).unwrap_or(expected);
            assert_eq!(
                honest, expected,
                "with nothing captured, the wall clock stands in"
            );
        }

        #[test]
        fn a_cold_recording_counts_every_sample() {
            // A cold start seeds nothing, so the arithmetic must be the identity.
            assert_eq!(
                captured_duration(24_000, 0, 48_000),
                Some(Duration::from_millis(500))
            );
        }

        #[test]
        fn captured_duration_is_none_without_a_sample_rate() {
            assert_eq!(captured_duration(48_000, 0, 0), None);
        }

        #[test]
        fn no_host_yielding_a_device_is_reported_as_no_device() {
            let hosts = [FakeHost::First];

            // Row 37: with every host empty the user must be told there is no
            // input device — the one thing they can act on — rather than handed a
            // stream error that names an internal step.
            let err = try_hosts(&hosts, Ok::<FakeHost, RecordingError>, |_| {
                Err::<&str, _>(RecordingError::InputDeviceUnavailable)
            })
            .unwrap_err();

            assert!(matches!(err, RecordingError::InputDeviceUnavailable));
            assert_eq!(err.to_string(), "no input device");
        }

        #[test]
        fn a_later_hosts_error_is_the_one_reported() {
            // A machine where the first host is empty and the second says the
            // device is busy should report busy, not "no device": the two have
            // different remedies and the classification downstream reads this
            // message to choose between them.
            //
            // The name used to say the *last* host's error wins. That stopped
            // being true when a host that fails to load began being skipped
            // rather than reported: the rule is now the last host that actually
            // tried to open a device, whatever came after it.
            let hosts = [FakeHost::First, FakeHost::Second];

            let err = try_hosts(&hosts, Ok::<FakeHost, RecordingError>, |id| {
                if *id == FakeHost::First {
                    Err::<&str, _>(RecordingError::InputDeviceUnavailable)
                } else {
                    Err(RecordingError::StreamBuild(
                        "the device is in use by another application".to_string(),
                    ))
                }
            })
            .unwrap_err();

            assert_eq!(
                crate::platform::mic_usage::classify_open_failure(&err.to_string()),
                crate::platform::mic_usage::OpenFailure::InUseByAnotherApplication,
                "the busy classification was lost: {err}"
            );
        }

        // ── Hold policy ────────────────────────────────────────────────

        #[test]
        fn a_press_and_a_warm_open_complete_on_the_shared_worker() {
            let _guard = crate::platform::audio::STOP_BOUNDARY_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            use crate::platform::{Recorder, WarmCapture};
            let manager = std::sync::Arc::new(super::RecordingManager::new());
            let (tx, rx) = std::sync::mpsc::channel();
            for press in [true, false] {
                let manager = manager.clone();
                let tx = tx.clone();
                std::thread::spawn(move || {
                    if press {
                        let _ = manager.start(None, None);
                    } else {
                        let _ = manager.warm_open(Duration::ZERO);
                    }
                    tx.send(()).unwrap();
                });
            }
            for _ in 0..2 {
                rx.recv_timeout(Duration::from_secs(10)).unwrap();
            }
        }

        #[test]
        fn a_zero_linger_closes_the_device_at_stop() {
            let manager = LocalRecordingManager::new();

            manager.set_linger(Duration::ZERO);

            assert!(!manager.hold_after_stop());
            assert_eq!(
                LocalRecordingManager::finite_linger(manager.linger_millis()),
                None
            );
        }

        #[test]
        fn a_finite_linger_is_a_real_window() {
            let manager = LocalRecordingManager::new();

            manager.set_linger(Duration::from_millis(5_000));

            assert!(manager.hold_after_stop());
            assert_eq!(
                LocalRecordingManager::finite_linger(manager.linger_millis()),
                Some(Duration::from_millis(5_000))
            );
        }

        #[test]
        fn a_seed_takes_the_label_of_the_stream_that_produced_it() {
            // The active recording is generation 8 and the seed came from the
            // warm stream at generation 7, so the seed keeps the warm device's
            // label instead of the new recording's.
            assert_eq!(
                seed_label_for_generation(
                    Some((8, Some("Built-in Microphone".to_owned()))),
                    Some((7, Some("USB Microphone".to_owned()))),
                    7,
                ),
                Some("USB Microphone".to_owned())
            );
            // The active recording matches, so it wins over the warm stream.
            assert_eq!(
                seed_label_for_generation(
                    Some((7, Some("USB Microphone".to_owned()))),
                    Some((7, Some("Built-in Microphone".to_owned()))),
                    7,
                ),
                Some("USB Microphone".to_owned())
            );
            // No live stream has the seed's generation, so there is no label and
            // a cold reopen drops the seed instead of prepending it.
            assert_eq!(
                seed_label_for_generation(
                    Some((8, Some("Built-in Microphone".to_owned()))),
                    None,
                    7,
                ),
                None
            );
        }

        #[test]
        fn a_cold_seed_without_a_label_is_dropped() {
            let manager = LocalRecordingManager::default();
            manager.store_wake_seed(1_000, 48_000, 7, vec![0.25; 4], None);

            assert!(manager
                .take_cold_wake_seed(48_000, "USB Microphone")
                .is_none());
        }

        #[test]
        fn a_cold_seed_carries_across_a_generation_change_and_resamples() {
            let manager = LocalRecordingManager::default();
            // The seed was captured on the warm stream (generation 7) at 48 kHz.
            // A cold reopen builds a new generation at 16 kHz, so the seed must
            // still be taken, resampled to the new rate, or the speech between
            // the wake phrase and the device open is lost.
            manager.store_wake_seed(
                1_000,
                48_000,
                7,
                vec![0.25; 4],
                Some("USB Microphone".to_string()),
            );

            let seed = manager
                .take_cold_wake_seed(16_000, "USB Microphone")
                .expect("a cold reopen carries the seed");
            // 1_000 samples at 48 kHz is 20.8 ms, which is sample 333 at 16 kHz.
            assert_eq!(seed.origin, 333);
            assert_eq!(seed.samples.len(), 1);
            assert_eq!(seed.source_rate, 48_000);
            // Taken and cleared, so the next press cannot inherit it.
            assert!(manager
                .take_cold_wake_seed(16_000, "USB Microphone")
                .is_none());
        }

        #[test]
        fn a_cold_seed_at_the_same_rate_is_returned_unchanged() {
            let manager = LocalRecordingManager::default();
            manager.store_wake_seed(
                2_000,
                48_000,
                7,
                vec![0.5; 4],
                Some("USB Microphone".to_string()),
            );

            let seed = manager
                .take_cold_wake_seed(48_000, "USB Microphone")
                .expect("a same-rate cold seed is taken");
            assert_eq!(seed.origin, 2_000);
            assert_eq!(seed.samples, vec![0.5; 4]);
            assert!(manager
                .take_cold_wake_seed(48_000, "USB Microphone")
                .is_none());
        }

        #[test]
        fn a_cold_seed_from_another_device_is_dropped() {
            let manager = LocalRecordingManager::default();
            manager.store_wake_seed(
                1_000,
                48_000,
                7,
                vec![0.25; 4],
                Some("USB Microphone".to_string()),
            );

            // The preferred microphone disconnected, so the reopen landed on a
            // different device. The seed must not be prepended to its audio.
            assert!(manager
                .take_cold_wake_seed(48_000, "Built-in Microphone")
                .is_none());
            // Dropped, not kept for a later press on the original device.
            assert!(manager
                .take_cold_wake_seed(48_000, "USB Microphone")
                .is_none());
        }

        #[test]
        fn a_stop_boundary_from_another_stream_is_dropped() {
            let _guard = crate::platform::audio::STOP_BOUNDARY_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // A stop boundary is taken only for the generation it was set on. A
            // replacement stream must not apply the old stream's boundary to its
            // pre-roll. The static is process-wide, so the lock keeps a recorder
            // test from clearing it mid-assertion.
            super::super::clear_pending_stop_boundary();
            super::super::set_pending_stop_boundary(1_600, 7);
            assert_eq!(super::super::take_pending_stop_boundary(7), Some(1_600));
            // Taken, so a second read finds nothing.
            assert_eq!(super::super::take_pending_stop_boundary(7), None);

            super::super::set_pending_stop_boundary(2_400, 7);
            // A different generation drops it rather than applying it.
            assert_eq!(super::super::take_pending_stop_boundary(8), None);
            // Dropped, so a later read on the original generation finds nothing.
            assert_eq!(super::super::take_pending_stop_boundary(7), None);
        }

        #[test]
        fn the_ready_forever_window_never_schedules_a_close() {
            let manager = LocalRecordingManager::new();

            // `u64::MAX` is the sentinel for "hold until closed", so it must not
            // be read as a window of 584 million years.
            manager.set_linger(Duration::from_millis(u64::MAX));

            assert!(manager.hold_after_stop());
            assert_eq!(
                LocalRecordingManager::finite_linger(manager.linger_millis()),
                None
            );
            assert_eq!(manager.linger_ms.load(Ordering::SeqCst), WARM_FOREVER_MS);
        }

        /// The ring a cold start collects into is sized from the device rate.
        ///
        /// Regression: only the warm path sized it, so a cold start left the
        /// shared ring at capacity zero. Nothing accumulated, so the stream that
        /// was left warm at stop handed the next press an empty ring: the
        /// pre-roll silently did nothing for anyone who had not turned on
        /// keep-ready, and the setting looked like it worked because the slider
        /// moved.
        #[test]
        fn a_cold_start_sizes_the_ring_it_collects_into() {
            let manager = LocalRecordingManager::new();
            manager.set_preroll(Duration::from_millis(500));

            // What a cold start does before its stream starts capturing.
            let sample_rate = 1_000;
            {
                let mut ring = manager.preroll.lock().unwrap();
                ring.cap = super::warm_ring_capacity(manager.preroll_requested(), sample_rate);
                ring.clear();
            }

            // The handoff window at 1 kHz is 34 000 samples, and the ring
            // accepts them: with capacity zero `push` drops everything and the
            // count stays at zero.
            manager.preroll.lock().unwrap().push(&vec![0.1; 34_000]);
            assert_eq!(manager.preroll.lock().unwrap().len(), 34_000);

            // Past the cap the oldest samples go, not the whole ring.
            manager.preroll.lock().unwrap().push(&vec![0.2; 1_000]);
            assert_eq!(manager.preroll.lock().unwrap().len(), 34_000);
        }

        #[test]
        fn a_zero_pre_roll_keeps_nothing_even_after_a_cold_start() {
            let manager = LocalRecordingManager::new();
            manager.set_preroll(Duration::ZERO);
            manager.preroll.lock().unwrap().cap = 100;

            let sink = StreamSink::new(SinkMode::Warm {
                preroll: Arc::clone(&manager.preroll),
            });
            sink.deliver(&[0.1; 100]);
            let (buffer, count) = sink.start_recording_trimmed(None, None, None, None, None, 0);

            assert_eq!(count, 0);
            assert!(buffer.lock().unwrap().is_empty());
        }

        #[test]
        fn a_pre_roll_length_alone_does_not_keep_the_device_open() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::ZERO);

            manager.set_preroll(Duration::from_millis(500));

            // Pre-roll and hold are separate decisions: keeping audio from
            // before a press is meaningless without a stream, but a stream is
            // not required by it.
            assert!(!manager.hold_after_stop());
        }

        #[test]
        fn turning_the_hold_off_releases_the_device() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));
            assert!(manager.linger_ms.load(Ordering::SeqCst) == WARM_FOREVER_MS);

            manager.set_linger(Duration::ZERO);

            assert!(!manager.has_warm_stream());
            assert_eq!(manager.linger_ms.load(Ordering::SeqCst), 0);
        }

        #[test]
        fn releasing_the_hold_leaves_the_post_recording_window_alone() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));
            // The user's own choice, made in the settings.
            manager.set_linger(Duration::from_millis(5_000));
            manager.set_linger_policy(Duration::from_millis(u64::MAX));

            manager.release_hold();

            assert_eq!(manager.linger_millis(), 0);
            assert!(!manager.has_warm_stream());

            // Now the window the user chose, restated: releasing the device must
            // not have been a way for the app to turn off a preference.
            manager.set_linger(Duration::from_millis(5_000));
            assert_eq!(manager.linger_millis(), 5_000);
        }

        #[test]
        fn restored_finite_linger_does_not_authorize_a_superseded_refresh() {
            let manager = LocalRecordingManager::default();
            manager.set_linger(Duration::from_millis(5_000));
            let generation = manager.close_matching_warm(None).unwrap();
            assert!(manager.refresh_can_reopen(generation));

            manager.release_hold();
            manager.set_linger(Duration::from_millis(5_000));
            assert!(!manager.refresh_can_reopen(generation));
        }

        #[test]
        fn a_refresh_keeps_the_stop_deadline_and_promotion_cancels_it() {
            let manager = LocalRecordingManager::default();
            manager.set_linger(Duration::from_millis(5_000));
            manager.linger_then_close(Duration::from_secs(5));
            let deadline = manager.current_linger_deadline().unwrap();
            let generation = manager.close_matching_warm(None).unwrap();
            assert!(manager.current_linger_deadline().is_none());
            assert!(manager.refresh_can_reopen(generation));
            // Simulate publication of the replacement stream.
            let opened = manager.advance_linger_generation();
            manager.linger_deadline.set(Some((deadline, opened)));
            assert_eq!(manager.current_linger_deadline(), Some(deadline));
            manager.promote_to_hold();
            assert!(manager.current_linger_deadline().is_none());
        }

        #[test]
        fn a_first_pcm_after_start_returns_updates_the_latest_summary() {
            let manager = LocalRecordingManager::default();
            let sink = super::StreamSink::new(super::SinkMode::Discard);
            manager.record_startup(super::AudioStartupTrace::begin(), Some(&sink));
            assert!(manager.last_startup_summary().unwrap().first_pcm.is_none());
            sink.deliver(&[0.25]);
            let wait = sink.first_pcm_wait().unwrap();
            drop(sink);
            assert_eq!(
                manager.last_startup_summary().unwrap().first_pcm,
                Some(wait)
            );
        }

        /// The built-in detector decides a device's priority, so a miss here
        /// means the machine's own microphone loses to a virtual one and a
        /// press records from a device that never captures anything.
        #[test]
        fn builtin_names_are_recognised_across_platforms() {
            use super::is_builtin_microphone_name;
            // macOS names its own hardware after the model.
            for name in [
                "MacBook Pro Microphone",
                "MacBook Air Microphone",
                "Mac mini Microphone",
                "iMac Microphone",
                "Mac Studio Microphone",
            ] {
                assert!(
                    is_builtin_microphone_name(name),
                    "{name} should read as built-in"
                );
            }
            // Portable and Linux namings.
            for name in [
                "Built-in Audio Analog Stereo",
                "builtin mic",
                "Internal Microphone",
                "Int Mic",
                "DMic0",
            ] {
                assert!(
                    is_builtin_microphone_name(name),
                    "{name} should read as built-in"
                );
            }
            // A device that merely happens to mention a microphone is not
            // built-in, and must not take the priority.
            for name in [
                "Blue Yeti Microphone",
                "USB Microphone",
                "AirPods Pro",
                "Scarlett Solo",
            ] {
                assert!(
                    !is_builtin_microphone_name(name),
                    "{name} should not read as built-in"
                );
            }
            // Matching is case-insensitive: every platform capitalises
            // differently.
            assert!(is_builtin_microphone_name("BUILT-IN MICROPHONE"));
        }

        #[test]
        fn setting_the_policy_alone_never_closes_a_held_stream() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));

            manager.set_linger_policy(Duration::ZERO);

            // The policy moved; the stream did not. This is the property the
            // front end relies on when it pushes the window on mount, and the
            // one `set_linger(0)` violates.
            assert_eq!(manager.linger_millis(), 0);
            assert!(!manager.has_warm_stream());
        }

        #[test]
        fn setting_the_linger_still_closes_a_stream_the_new_policy_rejects() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(5_000));

            manager.set_linger(Duration::ZERO);

            // Under a zero window nothing may be open between dictations, so this
            // path is the one that must close.
            assert_eq!(manager.linger_millis(), 0);
            assert!(!manager.has_warm_stream());
        }

        #[test]
        fn a_running_recording_is_never_handed_to_a_warm_open() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));

            // Stand in for a recording that is in flight: the guard is what
            // `open_warm` reads to decide whether the device is already taken.
            *manager.inner.lock().unwrap() = Some(super::ActiveRecording {
                stream: None,
                sink: None,
                preroll_after_stop: None,
                seed_samples: 0,
                buffer_origin: 0,
                cold_seed: false,
                start: std::time::Instant::now(),
                buffer: None,
                sample_rate: 48_000,
                device_label: "test device".to_string(),
                preferred: None,
                channels: 1,
            });

            // The front end asks for the hold as it stops the recording, so this
            // is the ordinary overlap, not an exotic race. Opening over it would
            // either fail on the device or steal it from the press in flight.
            manager
                .open_warm(Duration::from_millis(500))
                .expect("declining is not an error");
            assert!(!manager.has_warm_stream());
        }

        #[test]
        fn re_applying_the_same_preference_costs_nothing() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));
            manager.set_preferred_input_device(Some("Shure MV7".to_string()));
            manager.cache_successful_device(
                cpal::default_host().id(),
                "Shure MV7".to_string(),
                Some("shure mv7"),
            );
            assert!(manager.last_successful_device.lock().unwrap().is_some());

            // The command layer sets the preference on every press. Treating an
            // unchanged value as a change would reopen the held stream per
            // press, which is exactly the device open the hold exists to avoid,
            // and it would also throw away the device cache.
            manager.set_preferred_input_device(Some("  Shure MV7  ".to_string()));

            assert!(manager.last_successful_device.lock().unwrap().is_some());
        }

        #[test]
        fn the_warm_path_reads_the_device_the_press_will_ask_for() {
            // A hold opens a device with no press behind it, so this is the only
            // thing that tells it which one. Left unset, it opened the automatic
            // device and the first press replaced that stream, paying exactly the
            // cold open the hold exists to remove.
            let manager = LocalRecordingManager::new();
            manager.set_preferred_device(Some("  Shure MV7  ".to_string()));

            // Through the same setter the press path uses, so the two cannot
            // disagree about which device is preferred. Asserted where the press
            // path reads it: `open_warm` trims and drops an empty value.
            assert_eq!(
                manager.preferred_input_name.lock().unwrap().as_deref(),
                Some("Shure MV7")
            );
        }

        #[test]
        fn a_late_preparation_cannot_replace_a_successful_selection() {
            let manager = LocalRecordingManager::default();
            let host_id = cpal::default_host().id();
            let in_flight = manager.selection_generation.load(Ordering::SeqCst);
            manager.cache_successful_device(host_id, "New default".to_string(), None);
            manager.cache_device(host_id, "Old default".to_string(), None, Some(in_flight));

            let cache = manager.last_successful_device.lock().unwrap();
            assert_eq!(cache.as_ref().unwrap().device_label, "New default");
        }

        #[test]
        fn a_matching_preference_update_preserves_a_prepared_cache_entry() {
            let manager = LocalRecordingManager::default();
            manager.cache_successful_device(
                cpal::default_host().id(),
                "Shure MV7".to_string(),
                Some("shure mv7"),
            );
            manager.set_preferred_input_device(Some("Shure MV7".to_string()));

            let cache = manager.last_successful_device.lock().unwrap();
            assert_eq!(
                cached_device_rejection(cache.as_ref(), Some("shure mv7"), true),
                None
            );
            assert_eq!(
                cached_device_rejection(cache.as_ref(), None, true),
                Some("the preferred device changed")
            );
        }

        #[test]
        fn a_changed_preference_clears_the_device_cache() {
            let manager = LocalRecordingManager::new();
            manager.set_preferred_input_device(Some("Shure MV7".to_string()));
            manager.cache_successful_device(
                cpal::default_host().id(),
                "Shure MV7".to_string(),
                Some("shure mv7"),
            );

            // A real change has to drop the cache, or the next press tries the
            // device the user just moved off.
            manager.set_preferred_input_device(Some("MacBook Pro Microphone".to_string()));

            assert!(manager.last_successful_device.lock().unwrap().is_none());
        }

        #[test]
        fn changing_the_preferred_device_keeps_a_held_microphone_held() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));

            // The hold is what the user asked for, so a device change has to
            // move it rather than switch it off. Nothing opens in a unit test, so
            // what is asserted is the policy the reopen is gated on.
            assert_eq!(manager.linger_ms.load(Ordering::SeqCst), WARM_FOREVER_MS);

            manager.set_linger(Duration::from_millis(5_000));
            assert_ne!(manager.linger_ms.load(Ordering::SeqCst), WARM_FOREVER_MS);
        }

        #[test]
        fn a_status_line_names_the_policy_the_pre_roll_and_the_last_start() {
            let manager = LocalRecordingManager::new();

            let line = manager.status_line();

            assert!(line.contains("ready=false"), "{line}");
            assert!(line.contains("policy=cold"), "{line}");
            assert!(line.contains("preroll_ms=500"), "{line}");
            assert!(line.contains("last_start=none"), "{line}");
        }

        #[test]
        fn a_ready_forever_status_line_says_so() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(u64::MAX));

            let line = manager.status_line();

            assert!(line.contains("policy=ready-forever"), "{line}");
        }

        #[test]
        fn a_finite_status_line_shows_the_window() {
            let manager = LocalRecordingManager::new();
            manager.set_linger(Duration::from_millis(5_000));

            assert!(manager.status_line().contains("policy=linger-5000ms"));
        }

        #[test]
        fn the_pre_roll_setting_has_a_reader_that_reports_it() {
            let manager = LocalRecordingManager::new();

            manager.set_preroll(Duration::from_millis(1_200));

            // A stored setting nothing reads is a setting that silently does not
            // work, so the status line is asserted as its reader.
            assert!(manager.status_line().contains("preroll_ms=1200"));
        }

        #[test]
        fn resizing_the_pre_roll_while_nothing_is_held_clears_the_ring() {
            let manager = LocalRecordingManager::new();
            manager.preroll.lock().unwrap().cap = 999;
            manager.preroll.lock().unwrap().push(&[1.0]);

            manager.set_preroll(Duration::from_millis(500));

            // With no stream there is no rate to size against, so the ring is
            // left empty rather than carrying a stale capacity into the next
            // open, which would keep the wrong length of audio.
            let ring = manager.preroll.lock().unwrap();
            assert_eq!(ring.cap, 0);
            assert_eq!(ring.len(), 0);
        }

        // ── Startup trace wiring ───────────────────────────────────────

        #[test]
        fn a_cold_start_marks_the_stages_a_reader_expects() {
            let base = std::time::Instant::now();
            let mut trace = AudioStartupTrace::begin_at(base);
            trace.mark_at(AudioStartupStage::CommandEntered, Duration::from_micros(5));
            trace.mark_at(
                AudioStartupStage::DeviceResolved,
                Duration::from_micros(120),
            );

            let summary = trace.summary();

            // The three stages a cold start goes through are the three a reader
            // compares between builds.
            assert_eq!(
                summary.stage_at(AudioStartupStage::CommandEntered),
                Some(Duration::from_micros(5))
            );
            assert!(!summary.reused);
        }

        #[test]
        fn a_start_with_no_trace_has_no_summary() {
            let manager = LocalRecordingManager::new();

            // Nothing has started, so `capture_startup_timing` must report
            // nothing rather than a zeroed start that looks instantaneous.
            assert!(manager.last_startup_summary().is_none());
        }

        #[test]
        fn chunk_emitter_flushes_the_final_partial_chunk() {
            let chunks = Arc::new(Mutex::new(Vec::<(Vec<f32>, u64)>::new()));
            let callback_chunks = chunks.clone();
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                callback_chunks.lock().unwrap().push((chunk, offset));
            }));

            emitter.emit(&[0.1f32, 0.2f32]);
            emitter.emit(&[0.3f32]);
            emitter.flush();

            assert_eq!(
                *chunks.lock().unwrap(),
                vec![(vec![0.1f32, 0.2f32], 0), (vec![0.3f32], 2)]
            );
        }

        #[test]
        fn high_rate_preroll_and_live_pcm_fit_in_contiguous_events() {
            use crate::platform::MAX_CHUNK_EVENT_SAMPLES as LIMIT;
            const SEED: usize = 192_000 * 1350 / 1000;
            let seen = Arc::new(Mutex::new(Vec::new()));
            let recorded = Arc::clone(&seen);
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                assert!(chunk.len() <= LIMIT);
                recorded.lock().unwrap().push((chunk, offset));
            }));
            emitter.buffer_samples(&vec![0.25; SEED]);
            emitter.buffer_samples(&[0.5; 4096]);
            emitter.flush();
            emitter.emit(&[0.75]);
            emitter.flush();

            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 3);
            assert_eq!((seen[0].0.len(), seen[0].1), (LIMIT, 0));
            assert_eq!(
                (seen[1].0.len(), seen[1].1),
                (SEED + 4096 - LIMIT, LIMIT as u64)
            );
            assert_eq!(seen[2], (vec![0.75], (SEED + 4096) as u64));
            assert!(seen[0].0[..SEED].iter().all(|&sample| sample == 0.25));
            assert!(seen[0].0[SEED..]
                .iter()
                .chain(&seen[1].0)
                .all(|&sample| sample == 0.5));
        }

        #[test]
        fn chunk_offsets_stay_contiguous_when_dispatches_are_throttled() {
            let seen = Arc::new(Mutex::new(Vec::<(usize, u64)>::new()));
            let recorded = seen.clone();
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                recorded.lock().unwrap().push((chunk.len(), offset));
            }));

            // Five batches arrive inside one throttle window, so the throttle
            // coalesces them and the first batch leaves immediately. The exact
            // split is a timing detail, so the contract asserted here is that
            // the offsets tile the stream: each one starts where the previous
            // batch ended, whatever the throttle decided.
            for _ in 0..5 {
                emitter.emit(&[0.0f32; 128]);
            }
            emitter.flush();

            let seen = seen.lock().unwrap();
            let mut expected_offset = 0u64;
            for (len, offset) in seen.iter() {
                assert_eq!(*offset, expected_offset);
                expected_offset += *len as u64;
            }
            assert_eq!(expected_offset, 5 * 128);
        }

        /// The throttle was one inline block in each emitter, with the decide
        /// and the advance under one lock. That pairing is the load-bearing
        /// part: if the timestamp were taken twice, two callers inside one
        /// window would both be told they could emit.
        #[test]
        fn chunk_offset_keeps_counting_when_a_dispatch_is_skipped() {
            let seen = Arc::new(Mutex::new(Vec::<(usize, u64)>::new()));
            let recorded = seen.clone();
            let emitter = ChunkEmitter::new(Arc::new(move |chunk, offset| {
                recorded.lock().unwrap().push((chunk.len(), offset));
            }));

            emitter.emit(&[0.0f32; 4]);
            // An empty batch contributes no samples, so it must not consume an
            // index either.
            emitter.emit(&[]);
            emitter.flush();

            assert_eq!(*seen.lock().unwrap(), vec![(4, 0)]);
        }

        #[test]
        fn concurrent_chunk_dispatch_never_reuses_a_starting_index() {
            let seen = Arc::new(Mutex::new(Vec::<u64>::new()));
            let recorded = seen.clone();
            let emitter = ChunkEmitter::new(Arc::new(move |_chunk, offset| {
                recorded.lock().unwrap().push(offset);
            }));

            let mut threads = Vec::new();
            for _ in 0..8 {
                let emitter = emitter.clone();
                threads.push(std::thread::spawn(move || {
                    for _ in 0..200 {
                        emitter.emit(&[0.0f32; 16]);
                        emitter.flush();
                    }
                }));
            }
            for thread in threads {
                thread.join().expect("emitter thread panicked");
            }

            let seen = seen.lock().unwrap();
            let unique: HashSet<u64> = seen.iter().copied().collect();
            assert_eq!(
                unique.len(),
                seen.len(),
                "two dispatches claimed the same starting index"
            );
        }

        /// Uniqueness is not enough. The webview places each chunk at the
        /// offset it is handed, so a callback that runs *after* a later
        /// offset has been delivered leaves a hole in a stream whose samples
        /// were contiguous. The offset was claimed under `buffer` but the
        /// callback ran after that lock was released, which is the window
        /// this closes.
        ///
        /// The first callback is held inside the callback so a second
        /// dispatch has to get past it to be delivered. Samples are pushed
        /// straight into the buffer rather than through `emit`, so the
        /// throttle window cannot turn the second dispatch into a no-op and
        /// make the test pass for the wrong reason.
        #[test]
        fn a_dispatch_in_flight_is_delivered_before_the_next_one() {
            use std::sync::atomic::{AtomicBool, Ordering};
            use std::sync::Barrier;
            use std::time::Duration;

            let first_entered = Arc::new(Barrier::new(2));
            let release_first = Arc::new(Barrier::new(2));
            let second_started = Arc::new(AtomicBool::new(false));
            let seen = Arc::new(Mutex::new(Vec::<u64>::new()));

            let entered = first_entered.clone();
            let release = release_first.clone();
            let seen_in_callback = seen.clone();
            let emitter = ChunkEmitter::new(Arc::new(move |_chunk, offset| {
                if offset == 0 {
                    // Park inside the first callback. Everything recorded
                    // after this point is a delivery that overtook it.
                    entered.wait();
                    release.wait();
                }
                seen_in_callback.lock().unwrap().push(offset);
            }));

            let first = {
                let emitter = emitter.clone();
                std::thread::spawn(move || {
                    emitter
                        .buffer
                        .lock()
                        .unwrap()
                        .extend_from_slice(&[0.0f32; 4]);
                    emitter.flush();
                })
            };
            first_entered.wait();

            let second_started_in_thread = second_started.clone();
            let second = {
                let emitter = emitter.clone();
                std::thread::spawn(move || {
                    second_started_in_thread.store(true, Ordering::SeqCst);
                    emitter
                        .buffer
                        .lock()
                        .unwrap()
                        .extend_from_slice(&[0.0f32; 4]);
                    emitter.flush();
                })
            };
            while !second_started.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            // Long enough for the second dispatch to have been delivered if
            // nothing serialises it.
            std::thread::sleep(Duration::from_millis(200));
            assert!(
                seen.lock().unwrap().is_empty(),
                "a second dispatch reached the callback while the first was still in it"
            );

            release_first.wait();
            first.join().expect("first dispatch thread panicked");
            second.join().expect("second dispatch thread panicked");

            assert_eq!(
                *seen.lock().unwrap(),
                vec![0, 4],
                "chunks must reach the callback in the order their offsets were claimed"
            );
        }

        #[test]
        fn first_device_keeps_its_bare_name() {
            assert_eq!(
                disambiguated_label("Yeti Stereo Microphone", 0),
                "Yeti Stereo Microphone"
            );
        }

        #[test]
        fn repeated_names_get_an_ordinal_suffix() {
            assert_eq!(
                disambiguated_label("USB Microphone", 1),
                "USB Microphone (2)"
            );
            assert_eq!(
                disambiguated_label("USB Microphone", 2),
                "USB Microphone (3)"
            );
        }

        #[test]
        fn preferences_match_labels_case_insensitively() {
            assert!(device_matches_preferred(
                "USB Microphone (2)",
                "usb microphone (2)"
            ));
            assert!(!device_matches_preferred(
                "USB Microphone",
                "usb microphone (2)"
            ));
        }

        #[test]
        fn preferred_name_blocks_low_quality_keywords() {
            assert!(!is_preferred_input_device_name("AirPods Pro Microphone"));
            assert!(!is_preferred_input_device_name("Bluetooth Mic"));
        }

        #[test]
        fn preferred_name_detects_microphones() {
            assert!(is_preferred_input_device_name("Built-in Microphone"));
            assert!(is_preferred_input_device_name("Zoom Mic"));
            assert!(is_preferred_input_device_name("USB MIC"));
        }

        #[test]
        fn preferred_name_requires_microphone_context() {
            assert!(!is_preferred_input_device_name("USB Audio Device"));
        }
    }
}
