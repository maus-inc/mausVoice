//! Streaming voice activation for the desktop app.
//!
//! The sidecar owns the voice activity detector and the recogniser, so the
//! desktop process only taps the microphone and forwards audio. Silero VAD
//! segments speech, SenseVoice transcribes each segment and returns per-token
//! timestamps, and the desktop maps the configured phrase onto those tokens.
//!
//! Keeping this here rather than in the desktop process means the model is
//! loaded once, the detector is the same one the transcription path trusts, and
//! the desktop never has to link an ONNX runtime just to listen for a phrase.

use std::collections::HashMap;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sherpa_onnx::{SileroVadModelConfig, VadModelConfig, VoiceActivityDetector};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::WhisperModel;
use crate::state::AppState;

/// Silero VAD weights. The digest matches the official `asr-models` release
/// asset; the pinned mirror is used because the sidecar's model download policy
/// only follows Hugging Face hosts.
const VAD_MODEL_URL: &str = "https://huggingface.co/R4kSo1997/sherpa-onnx-silero-vad-v5/resolve/4a6e5a75370a3ca741c950f8feda0dbed11c18ac/silero_vad.onnx";
const VAD_MODEL_SHA256: &str = "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6";
const VAD_MODEL_FILENAME: &str = "silero_vad.onnx";
const VAD_MODEL_DIRECTORY: &str = "vad";
/// The artifact is 643 KiB. Anything near this bound is not the model.
const VAD_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// A session that stops receiving chunks is almost certainly a crashed or
/// disconnected client, so its detector and audio buffer must not sit in memory
/// forever. Ten minutes of no activity marks it stale.
#[cfg(not(test))]
const SESSION_IDLE_TTL: Duration = Duration::from_secs(10 * 60);
#[cfg(test)]
const SESSION_IDLE_TTL: Duration = Duration::from_millis(50);

const SWEEP_INTERVAL: Duration = Duration::from_secs(60);

/// Upper bound on one detector segment, in seconds, while speech is idle. The
/// desktop worker seeds a wake take from a fixed detection ring sized above this
/// bound, so forcing a segment closed here guarantees the ring always holds a
/// whole segment and a long utterance cannot drop its earliest post-phrase
/// audio.
const MAX_SEGMENT_SECONDS: u64 = 8;
const MAX_SEGMENT_SAMPLES: u64 = MAX_SEGMENT_SECONDS * 16_000;

/// Hard bound on one detector segment regardless of speech, in seconds.
///
/// sherpa-onnx 1.13.5 does not close a segment at `max_speech_duration`. Once
/// the buffer passes it the detector only switches to a stricter threshold and a
/// shorter silence window (`AcceptWaveform` in `voice-activity-detector.cc`), so
/// a stream the model keeps calling speech grows the native buffer and copies
/// the whole segment on every append. Flushing at this bound trades one split
/// phrase for a bounded buffer, which is the right way round: the soft bound
/// above still flushes as soon as speech pauses.
const HARD_MAX_SEGMENT_SECONDS: u64 = 30;
const HARD_MAX_SEGMENT_SAMPLES: u64 = HARD_MAX_SEGMENT_SECONDS * 16_000;

/// sherpa-onnx 1.13.5 counts samples in an i32, so a session that runs long
/// enough would overflow it and corrupt segment offsets. Rotate to a fresh
/// detector before that, leaving a margin of ten minutes of audio.
const DETECTOR_SAMPLE_LIMIT: u64 = (i32::MAX as u64).saturating_sub(16_000 * 600);

/// The three user-facing sensitivity levels.
///
/// The UI never exposes detector parameters. Each level maps to one coherent
/// set of Silero thresholds, so "high" reacts to quieter speech and closes a
/// segment sooner at the cost of more background-noise triggers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Sensitivity {
    Low,
    #[default]
    Balanced,
    High,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct VadProfile {
    threshold: f32,
    min_silence_duration: f32,
    min_speech_duration: f32,
    /// Long enough for the maximum configured phrase at a slow speaking rate.
    max_speech_duration: f32,
}

impl Sensitivity {
    fn profile(self) -> VadProfile {
        match self {
            Self::Low => VadProfile {
                threshold: 0.60,
                min_silence_duration: 0.35,
                min_speech_duration: 0.30,
                max_speech_duration: 8.0,
            },
            Self::Balanced => VadProfile {
                threshold: 0.50,
                min_silence_duration: 0.25,
                min_speech_duration: 0.25,
                max_speech_duration: 8.0,
            },
            Self::High => VadProfile {
                threshold: 0.40,
                min_silence_duration: 0.20,
                min_speech_duration: 0.20,
                max_speech_duration: 8.0,
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationToken {
    pub text: String,
    /// Seconds relative to the start of this segment.
    pub start: f32,
    /// Seconds relative to the start of this segment.
    pub end: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationSegment {
    /// Sample index at 16 kHz relative to the start of the stream.
    pub start_sample: u64,
    /// Sample index at 16 kHz relative to the start of the stream.
    pub end_sample: u64,
    pub text: String,
    pub tokens: Vec<VoiceActivationToken>,
}

/// One streaming detection session: a Silero detector plus the recogniser that
/// transcribes each segment it closes.
pub struct VoiceActivationSession {
    model: WhisperModel,
    model_path: PathBuf,
    language: Option<String>,
    hallucination_filter_enabled: bool,
    vad: VoiceActivityDetector,
    last_activity: Instant,
    profile: VadProfile,
    vad_model: PathBuf,
    /// Samples fed to the current detector since it was created.
    fed_samples: u64,
    /// Absolute sample offset of the current detector's zero, for a session
    /// long enough that the detector was rotated.
    vad_offset: u64,
    /// Samples fed since the current segment began, used to bound its length.
    samples_since_flush: u64,
    /// Set by DELETE. A batch queued behind the session lock then returns
    /// without running the recogniser for a stream nobody will read.
    cancelled: bool,
}

impl VoiceActivationSession {
    /// Build a detector and warm the recogniser so the first wake phrase is not
    /// delayed by a cold model load.
    pub fn new(
        model: WhisperModel,
        model_path: PathBuf,
        language: Option<String>,
        sensitivity: Sensitivity,
        hallucination_filter_enabled: bool,
        vad_model: &Path,
    ) -> Result<Self, String> {
        if !model.is_onnx() {
            return Err(format!(
                "voice activation needs an ONNX model, got '{}'",
                model.as_slug()
            ));
        }
        let profile = sensitivity.profile();
        let vad = build_detector(profile, vad_model)?;

        crate::onnx_inference::warm(model, &model_path, language.as_deref())?;

        Ok(Self {
            model,
            model_path,
            language,
            hallucination_filter_enabled,
            vad,
            last_activity: Instant::now(),
            profile,
            vad_model: vad_model.to_path_buf(),
            fed_samples: 0,
            vad_offset: 0,
            samples_since_flush: 0,
            cancelled: false,
        })
    }

    /// Feed 16 kHz mono samples and return every speech segment the detector
    /// closed while consuming them.
    pub fn append(&mut self, samples: &[f32]) -> Result<Vec<VoiceActivationSegment>, String> {
        ensure_live(self.cancelled)?;
        if samples.is_empty() {
            return Ok(Vec::new());
        }
        let mut segments = Vec::new();
        let mut failure: Option<String> = None;
        if self.fed_samples.saturating_add(samples.len() as u64) > DETECTOR_SAMPLE_LIMIT {
            // A rebuild failure is the only hard error: it leaves the old
            // detector and its counters intact, so the chunk must not be fed.
            // A drain failure after a successful rotation is kept and folded
            // into the append result below.
            let (mut rotated, rotate_failure) = self.rotate_detector()?;
            segments.append(&mut rotated);
            failure = rotate_failure;
        }
        self.vad.accept_waveform(samples);
        self.fed_samples = self.fed_samples.saturating_add(samples.len() as u64);
        self.samples_since_flush = self
            .samples_since_flush
            .saturating_add(samples.len() as u64);
        self.last_activity = Instant::now();
        // Bound a segment by stream time. The soft bound waits for a speech pause
        // so a phrase is not split; the hard bound fires even mid-speech, because
        // the detector's `max_speech_duration` only tightens its thresholds and
        // never closes an active segment.
        if self.samples_since_flush >= HARD_MAX_SEGMENT_SAMPLES
            || (self.samples_since_flush >= MAX_SEGMENT_SAMPLES && !self.vad.detected())
        {
            self.vad.flush();
            self.samples_since_flush = 0;
        }
        match self.drain_segments() {
            Ok(mut drained) => segments.append(&mut drained),
            Err(error) => {
                failure.get_or_insert(error);
            }
        }
        // Partial success across the whole append: keep every segment that
        // transcribed, and report an error only when nothing did.
        match failure {
            Some(error) if segments.is_empty() => Err(error),
            _ => Ok(segments),
        }
    }

    /// Emit what the current detector still holds, then start a fresh one so the
    /// i32 sample counter cannot overflow on a very long session.
    ///
    /// A rebuild failure is the only hard error, and it is returned before the
    /// old detector is touched. A drain failure after rotation is returned
    /// separately, because the rotation has already happened and the caller can
    /// still feed the incoming chunk.
    fn rotate_detector(&mut self) -> Result<(Vec<VoiceActivationSegment>, Option<String>), String> {
        // Build the replacement first. If that fails, the current detector and
        // its counters are untouched, so the session stays consistent.
        let fresh = build_detector(self.profile, &self.vad_model)?;
        self.vad.flush();
        self.samples_since_flush = 0;
        let (segments, failure) = match self.drain_segments() {
            Ok(segments) => (segments, None),
            Err(error) => (Vec::new(), Some(error)),
        };
        // The old detector's timeline ends here whether or not its segments
        // transcribed. Advancing the offset and replacing the detector on every
        // path keeps later offsets correct; a failed drain never leaves the old
        // detector with a counter that no longer matches what it has consumed.
        self.vad_offset = self.vad_offset.saturating_add(self.fed_samples);
        self.fed_samples = 0;
        self.vad = fresh;
        Ok((segments, failure))
    }

    /// Flush any trailing speech and return the remaining segments.
    pub fn finalize(&mut self) -> Result<Vec<VoiceActivationSegment>, String> {
        ensure_live(self.cancelled)?;
        self.vad.flush();
        self.last_activity = Instant::now();
        self.drain_segments()
    }

    fn drain_segments(&mut self) -> Result<Vec<VoiceActivationSegment>, String> {
        let mut segments = Vec::new();
        let mut failure: Option<String> = None;
        let base = self.vad_offset;
        while let Some(segment) = self.vad.front() {
            let start_sample = base.saturating_add(segment.start().max(0) as u64);
            let end_sample = start_sample.saturating_add(segment.n().max(0) as u64);
            if should_skip_silent_segment(self.hallucination_filter_enabled, segment.samples()) {
                self.vad.pop();
                self.samples_since_flush = 0;
                continue;
            }
            match crate::onnx_inference::transcribe_timed(
                self.model,
                &self.model_path,
                segment.samples(),
                self.language.as_deref(),
                None,
            ) {
                Ok(transcription) => segments.push(VoiceActivationSegment {
                    start_sample,
                    end_sample,
                    text: transcription.text,
                    tokens: transcription
                        .tokens
                        .into_iter()
                        .map(|token| VoiceActivationToken {
                            text: token.text,
                            start: token.start,
                            end: token.end,
                        })
                        .collect(),
                }),
                // Drop only the failing segment so it cannot block the queue
                // head, and keep transcribing the rest of the batch rather than
                // discarding the segments that already succeeded. Log every
                // failure; only the last is kept for the return.
                Err(error) => {
                    tracing::warn!(
                        "voice activation dropped a segment that failed to transcribe: {error}"
                    );
                    failure = Some(error);
                }
            }
            self.vad.pop();
            self.samples_since_flush = 0;
        }
        match failure {
            // Nothing transcribed: report the failure so the worker can mark
            // the sidecar unavailable instead of silently returning nothing.
            Some(error) if segments.is_empty() => Err(error),
            _ => Ok(segments),
        }
    }

    /// Marks the session deleted. A batch already queued behind the session
    /// lock then returns without running the recogniser, so a stream the
    /// desktop abandoned after a failed append costs nothing further.
    pub fn cancel(&mut self) {
        self.cancelled = true;
    }

    fn is_stale(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.last_activity) >= SESSION_IDLE_TTL
    }
}

const CANCELLED_SESSION: &str = "voice activation session was deleted";

fn ensure_live(cancelled: bool) -> Result<(), String> {
    if cancelled {
        return Err(CANCELLED_SESSION.to_string());
    }
    Ok(())
}

fn build_detector(profile: VadProfile, vad_model: &Path) -> Result<VoiceActivityDetector, String> {
    let silero = SileroVadModelConfig {
        model: Some(vad_model.to_string_lossy().into_owned()),
        threshold: profile.threshold,
        min_silence_duration: profile.min_silence_duration,
        min_speech_duration: profile.min_speech_duration,
        window_size: 512,
        max_speech_duration: profile.max_speech_duration,
    };
    let config = VadModelConfig {
        silero_vad: silero,
        ten_vad: Default::default(),
        sample_rate: 16_000,
        num_threads: 1,
        provider: Some("cpu".to_owned()),
        debug: false,
    };
    VoiceActivityDetector::create(&config, 30.0)
        .ok_or_else(|| "failed to create the voice activity detector".to_string())
}

/// Whether a closed VAD segment is too quiet to transcribe. This is the same
/// near-silence gate the batch transcription path applies, so a streaming
/// detection session and a one-shot clip reject a quiet room the same way.
fn should_skip_silent_segment(enabled: bool, samples: &[f32]) -> bool {
    enabled
        && crate::transcription::is_near_silent(
            samples,
            NonZeroU32::new(16_000).expect("16 kHz is non-zero"),
            crate::transcription::SILENCE_RMS_THRESHOLD,
        )
}

#[derive(Clone, Default)]
pub struct VoiceActivationRegistry {
    inner: Arc<Mutex<HashMap<Uuid, Arc<SessionSlot>>>>,
    /// Committed sessions plus slots reserved by a create still building its
    /// detector, so construction cannot overshoot [`MAX_SESSIONS`].
    live: Arc<AtomicUsize>,
}

/// How many activation sessions may hold a detector at once. The desktop runs
/// one worker, so this only binds a burst of abandoned or hostile creates: each
/// session owns a detector and its native audio buffer, and the idle sweep alone
/// lets a burst allocate all of them before the first one goes stale.
const MAX_SESSIONS: usize = 8;

/// A slot reserved before a detector is built. It holds the count while the
/// build runs and is released on drop unless the caller commits it, so a failed
/// construction frees the slot for the next worker.
pub struct SessionReservation {
    registry: VoiceActivationRegistry,
    committed: bool,
}

impl SessionReservation {
    /// Hands the reserved slot to the session it built. The permit lives as long
    /// as the session does, so a slot stays counted while a removed session is
    /// still inside an append.
    fn into_permit(mut self) -> SessionPermit {
        self.committed = true;
        SessionPermit {
            live: Arc::clone(&self.registry.live),
        }
    }
}

impl Drop for SessionReservation {
    fn drop(&mut self) {
        if !self.committed {
            self.registry.live.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// Holds one of the [`MAX_SESSIONS`] slots for as long as its session is alive.
/// Releasing it on drop rather than on `remove` keeps the count honest while a
/// deleted or finalized session is still running an append.
struct SessionPermit {
    live: Arc<AtomicUsize>,
}

impl Drop for SessionPermit {
    fn drop(&mut self) {
        self.live.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A registered session together with the cap slot it holds. The map stores
/// this rather than the bare session, so a handle that outlives `remove` keeps
/// the slot counted.
pub struct SessionSlot {
    session: StdMutex<VoiceActivationSession>,
    _permit: SessionPermit,
}

impl std::ops::Deref for SessionSlot {
    type Target = StdMutex<VoiceActivationSession>;

    fn deref(&self) -> &Self::Target {
        &self.session
    }
}

fn evict_idle(store: &mut HashMap<Uuid, Arc<SessionSlot>>, now: Instant) -> usize {
    let before = store.len();
    store.retain(|_, session| {
        session
            .try_lock()
            .map(|guard| !guard.is_stale(now))
            .unwrap_or(true)
    });
    before - store.len()
}

impl VoiceActivationRegistry {
    /// Reserves a slot for a session that is about to be built.
    ///
    /// Idle sessions are evicted first so a dead client's slot comes back
    /// before a live worker is refused. The reservation is released on drop, so
    /// a detector that fails to build does not consume capacity.
    pub async fn reserve(&self) -> Result<SessionReservation, String> {
        // Eviction drops the entry's permit, which frees the slot unless an
        // in-flight append still holds a handle to that session.
        {
            let mut store = self.inner.lock().await;
            evict_idle(&mut store, Instant::now());
        }
        let mut current = self.live.load(Ordering::SeqCst);
        loop {
            if current >= MAX_SESSIONS {
                return Err(format!(
                    "voice activation is at its {MAX_SESSIONS}-session limit"
                ));
            }
            match self.live.compare_exchange(
                current,
                current + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => {
                    return Ok(SessionReservation {
                        registry: self.clone(),
                        committed: false,
                    })
                }
                Err(actual) => current = actual,
            }
        }
    }

    /// Inserts a built session, taking over the slot its reservation holds.
    pub async fn create(
        &self,
        session: VoiceActivationSession,
        reservation: SessionReservation,
    ) -> Uuid {
        let session_id = Uuid::new_v4();
        // Commit inside the locked section with the insertion and no await
        // between them. Committing before the lock leaked the slot whenever the
        // future was cancelled while waiting: the count stayed up and no session
        // existed for `remove` or the sweeper to decrement.
        let mut store = self.inner.lock().await;
        let permit = reservation.into_permit();
        store.insert(
            session_id,
            Arc::new(SessionSlot {
                session: StdMutex::new(session),
                _permit: permit,
            }),
        );
        session_id
    }

    pub async fn get(&self, session_id: Uuid) -> Option<Arc<SessionSlot>> {
        self.inner.lock().await.get(&session_id).cloned()
    }

    /// Removes a session from the registry. The cap slot is not released here:
    /// the returned handle keeps it counted until the last clone drops, so a
    /// delete or finalize running beside an append cannot let a replacement in
    /// past [`MAX_SESSIONS`].
    pub async fn remove(&self, session_id: Uuid) -> Option<Arc<SessionSlot>> {
        self.inner.lock().await.remove(&session_id)
    }

    /// Evict sessions that have been idle past [`SESSION_IDLE_TTL`]. A session
    /// currently inside a blocking append is kept for the next pass.
    pub async fn sweep_stale(&self) -> usize {
        let mut store = self.inner.lock().await;
        evict_idle(&mut store, Instant::now())
    }

    pub fn spawn_sweeper(&self) {
        let registry = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SWEEP_INTERVAL);
            interval.tick().await;
            loop {
                interval.tick().await;
                let evicted = registry.sweep_stale().await;
                if evicted > 0 {
                    tracing::info!(evicted, "evicted stale voice activation sessions");
                }
            }
        });
    }
}

/// Reads the cached VAD model without trusting its size on disk. The metadata
/// check races with a replacement, so the read itself stops at the bound and an
/// oversized file is rejected before it is hashed.
async fn read_vad_model_bounded(path: PathBuf) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let file = std::fs::File::open(&path).map_err(|error| error.to_string())?;
        let mut bytes = Vec::new();
        file.take(VAD_MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > VAD_MAX_BYTES {
            return Err("cached VAD model exceeds the size limit".to_string());
        }
        Ok(bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Serialises the cache check, download, and publish. Two overlapping first-use
/// requests would otherwise both download and write the same temporary path, and
/// the second rename would fail after the first had already installed the model.
static VAD_INSTALL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Validate the local Silero VAD weights without touching the network. Stream
/// creation calls this so opening a stream never triggers a download; the
/// explicit prepare endpoint is the only place that downloads.
pub async fn local_vad_model(state: &AppState) -> Result<PathBuf, String> {
    let path = state
        .config
        .models_dir
        .join(VAD_MODEL_DIRECTORY)
        .join(VAD_MODEL_FILENAME);
    let existing = read_vad_model_bounded(path.clone()).await.map_err(|_| {
        "voice activation's speech detector is not installed; download it from Settings".to_string()
    })?;
    if sha256_hex(&existing) != VAD_MODEL_SHA256 {
        return Err(
            "voice activation's speech detector failed validation; download it again from Settings"
                .to_string(),
        );
    }
    Ok(path)
}

/// Download the Silero VAD weights if they are missing or do not match the
/// pinned digest.
pub async fn ensure_vad_model(state: &AppState) -> Result<PathBuf, String> {
    let _install = VAD_INSTALL_LOCK.lock().await;
    let directory = state.config.models_dir.join(VAD_MODEL_DIRECTORY);
    let path = directory.join(VAD_MODEL_FILENAME);
    if let Ok(existing) = read_vad_model_bounded(path.clone()).await {
        if sha256_hex(&existing) == VAD_MODEL_SHA256 {
            return Ok(path);
        }
    }

    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|error| format!("failed to create the VAD model directory: {error}"))?;
    crate::state::validate_model_download_url(VAD_MODEL_URL)?;
    let response = state
        .http_client
        .get(VAD_MODEL_URL)
        // The shared client has no timeout, so a stalled host would hold this
        // future forever. This bound covers the body read as well.
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await
        .map_err(|error| format!("failed to download the VAD model: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("VAD model download returned {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > VAD_MAX_BYTES)
    {
        return Err("VAD model download exceeded the size limit".to_string());
    }
    let mut response = response;
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len() as u64 + chunk.len() as u64 > VAD_MAX_BYTES {
                    return Err("VAD model download exceeded the size limit".to_string());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(error) => return Err(format!("failed to read the VAD model: {error}")),
        }
    }
    if sha256_hex(&bytes) != VAD_MODEL_SHA256 {
        return Err("VAD model digest did not match the pinned value".to_string());
    }

    let temporary = path.with_extension("onnx.tmp");
    tokio::fs::write(&temporary, &bytes)
        .await
        .map_err(|error| format!("failed to write the VAD model: {error}"))?;
    tokio::fs::rename(&temporary, &path)
        .await
        .map_err(|error| format!("failed to publish the VAD model: {error}"))?;
    Ok(path)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        ensure_live, sha256_hex, should_skip_silent_segment, Sensitivity, VoiceActivationRegistry,
        CANCELLED_SESSION,
    };

    #[tokio::test]
    async fn a_burst_of_creates_is_capped_before_the_detector_is_built() {
        // Each session owns a detector and its native buffer, so the slot is
        // taken before the build rather than after. A build that fails drops its
        // reservation, and the next worker can take the freed slot.
        let registry = VoiceActivationRegistry::default();
        let mut held = Vec::new();
        for _ in 0..super::MAX_SESSIONS {
            held.push(registry.reserve().await.expect("a slot is available"));
        }
        assert!(
            registry.reserve().await.is_err(),
            "one more than the cap is refused"
        );
        drop(held.pop());
        assert!(
            registry.reserve().await.is_ok(),
            "a released slot is reusable"
        );
    }

    #[tokio::test]
    async fn a_reserved_slot_is_released_only_when_its_permit_drops() {
        // A removed session keeps its detector alive until the last handle
        // drops, so the slot must be held by the session rather than by the
        // registry entry. Otherwise a replacement could be admitted while the
        // removed detector still exists and the cap would be exceeded.
        let registry = VoiceActivationRegistry::default();
        let permit = registry
            .reserve()
            .await
            .expect("a slot is available")
            .into_permit();
        let mut held = Vec::new();
        for _ in 0..super::MAX_SESSIONS - 1 {
            held.push(registry.reserve().await.expect("a slot is available"));
        }
        assert!(
            registry.reserve().await.is_err(),
            "the permit holds the last slot"
        );
        drop(held);
        assert!(
            registry.reserve().await.is_ok(),
            "the freed reservations leave only the permit's slot"
        );
        drop(permit);
        assert!(
            registry.reserve().await.is_ok(),
            "dropping the permit releases the slot"
        );
    }

    #[test]
    fn a_cancelled_session_refuses_further_work() {
        assert!(ensure_live(false).is_ok());
        assert_eq!(ensure_live(true), Err(CANCELLED_SESSION.to_string()));
    }

    #[test]
    fn sensitivity_defaults_to_balanced() {
        assert_eq!(Sensitivity::default(), Sensitivity::Balanced);
    }

    #[test]
    fn sensitivity_thresholds_get_more_permissive() {
        let low = Sensitivity::Low.profile();
        let balanced = Sensitivity::Balanced.profile();
        let high = Sensitivity::High.profile();
        assert!(high.threshold < balanced.threshold);
        assert!(balanced.threshold < low.threshold);
        assert!(high.min_silence_duration < balanced.min_silence_duration);
        assert!(balanced.min_silence_duration < low.min_silence_duration);
        assert_eq!(low.max_speech_duration, high.max_speech_duration);
    }

    #[test]
    fn sensitivity_serializes_as_kebab_case() {
        assert_eq!(serde_json::to_string(&Sensitivity::Low).unwrap(), "\"low\"");
        assert_eq!(
            serde_json::from_str::<Sensitivity>("\"high\"").unwrap(),
            Sensitivity::High
        );
    }

    #[test]
    fn sha256_hex_matches_a_known_digest() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn silent_segments_are_skipped_only_when_the_filter_is_enabled() {
        let quiet = vec![0.0_f32; 16_000];
        let mut speech = vec![0.0_f32; 16_000];
        for (index, sample) in speech.iter_mut().enumerate() {
            *sample = (index as f32 * 0.2).sin() * 0.3;
        }
        assert!(should_skip_silent_segment(true, &quiet));
        assert!(!should_skip_silent_segment(true, &speech));
        assert!(!should_skip_silent_segment(false, &quiet));
    }
}
