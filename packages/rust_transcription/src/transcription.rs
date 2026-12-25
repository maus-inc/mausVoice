use std::collections::HashMap;
#[cfg(feature = "gpu")]
use std::ffi::CStr;
use std::num::{NonZeroU32, NonZeroUsize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::compute::ComputeMode;
use crate::models::WhisperModel;
use serde::Serialize;
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperError,
};

pub(crate) const SILENCE_RMS_THRESHOLD: f32 = 0.0025;
const SILENCE_WINDOW_SECONDS: f64 = 0.3;

/// Deadline for device resolution, state creation and native inference.
///
/// The desktop gives the whole finalize step 90 seconds
/// (`FINALIZATION_BOUNDS.outerMs`). A sidecar that only ever returns after the
/// native call finishes therefore loses that race by construction: the app stops
/// waiting, the HTTP request is abandoned, and the blocking task keeps a core
/// busy with no owner. Finishing below the outer bound lets the sidecar return a
/// real error and stop the native work instead of leaving it running. Model
/// validation runs before this deadline and now caches its context, so the load
/// is not repeated inside the bound.
pub const DEFAULT_INFERENCE_TIMEOUT: Duration = Duration::from_secs(75);
pub const INFERENCE_TIMEOUT_ENV: &str = "RUST_TRANSCRIPTION_INFERENCE_TIMEOUT_MS";
/// Overrides the decoder thread count. The issue benchmark asks for 1, 2 and 4.
pub const INFERENCE_THREADS_ENV: &str = "RUST_TRANSCRIPTION_INFERENCE_THREADS";

/// Keeps native contexts resident for the selected model and the previous one.
/// Settings validation used to load every downloaded model and never reuse the
/// context, so a 4 GB machine held several full models at once.
const MAX_CACHED_CONTEXTS: usize = 2;
/// Overrides the resident context count, clamped to 1..=2. A 4 GB machine can
/// set 1 so switching models does not hold two full models at once.
pub const CONTEXT_CACHE_SIZE_ENV: &str = "RUST_TRANSCRIPTION_CONTEXT_CACHE_SIZE";

/// A settings refresh must not hang on a native model load that never returns.
const MODEL_VALIDATION_TIMEOUT: Duration = Duration::from_secs(30);
/// whisper-rs defaults to `min(4, hardware_concurrency)`. Keep that ceiling and
/// let the environment override it for the AVX-only benchmark.
const MAX_INFERENCE_THREADS: i32 = 4;

/// Cooperative cancellation shared with the whisper abort callback.
///
/// A `spawn_blocking` task cannot be aborted through its `JoinHandle` once it has
/// started. The callback is the only thing that stops native inference, so the
/// desktop's cancel path signals this flag and whisper checks it between graph
/// computations.
#[derive(Clone, Default)]
pub struct InferenceCancel {
    cancelled: Arc<AtomicBool>,
}

impl InferenceCancel {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InferenceAbort {
    Cancelled,
    TimedOut,
}

/// The deadline plus the client cancel flag, sampled by the abort callback.
#[derive(Clone)]
struct InferenceDeadline {
    started: Instant,
    timeout: Duration,
    cancel: InferenceCancel,
}

impl InferenceDeadline {
    fn new(cancel: InferenceCancel, timeout: Duration) -> Self {
        Self {
            started: Instant::now(),
            timeout,
            cancel,
        }
    }

    fn abort_reason(&self) -> Option<InferenceAbort> {
        if self.cancel.is_cancelled() {
            Some(InferenceAbort::Cancelled)
        } else if self.started.elapsed() >= self.timeout {
            Some(InferenceAbort::TimedOut)
        } else {
            None
        }
    }

    fn remaining(&self) -> Duration {
        self.timeout.saturating_sub(self.started.elapsed())
    }
}

fn abort_message(reason: InferenceAbort, timeout: Duration) -> String {
    match reason {
        InferenceAbort::Cancelled => "inference cancelled by the client".to_string(),
        InferenceAbort::TimedOut => format!("inference timed out after {}ms", timeout.as_millis()),
    }
}

/// Reads the deadline the inference is running against.
///
/// # Safety
/// `user_data` must point at a live `InferenceDeadline` for the whole call.
unsafe extern "C" fn abort_callback(user_data: *mut std::ffi::c_void) -> bool {
    let deadline = &*(user_data as *const InferenceDeadline);
    deadline.abort_reason().is_some()
}

struct ProgressProbe {
    started: Instant,
    first_callback_us: AtomicU64,
    bucket: AtomicU8,
    record_first_callback: bool,
}

/// Reports whisper.cpp progress in 25 percent buckets and records the first
/// callback so the benchmark can split encoder from decoder time.
///
/// # Safety
/// `user_data` must point at a live `ProgressProbe` for the whole call.
unsafe extern "C" fn progress_callback(
    _context: *mut whisper_rs::whisper_rs_sys::whisper_context,
    _state: *mut whisper_rs::whisper_rs_sys::whisper_state,
    progress: i32,
    user_data: *mut std::ffi::c_void,
) {
    let probe = &*(user_data as *const ProgressProbe);
    if probe.record_first_callback {
        let _ = probe.first_callback_us.compare_exchange(
            0,
            probe.started.elapsed().as_micros() as u64,
            Ordering::Relaxed,
            Ordering::Relaxed,
        );
    }
    let value = (progress.clamp(0, 100) / 25) as u8;
    if probe.bucket.swap(value, Ordering::Relaxed) < value {
        tracing::info!(progress, "whisper inference progress");
    }
}

/// Parses `RUST_TRANSCRIPTION_INFERENCE_TIMEOUT_MS`, clamped to 1 s..=10 min.
pub(crate) fn inference_timeout_from_env(value: Option<&str>) -> Duration {
    value
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map_or(DEFAULT_INFERENCE_TIMEOUT, |ms| {
            Duration::from_millis(ms.clamp(1_000, 10 * 60 * 1_000))
        })
}

/// Parses `RUST_TRANSCRIPTION_INFERENCE_THREADS`, clamped to 1..=4.
pub(crate) fn inference_threads_from_env(value: Option<&str>) -> i32 {
    value
        .and_then(|value| value.trim().parse::<i32>().ok())
        .map_or_else(default_inference_threads, |threads| {
            threads.clamp(1, MAX_INFERENCE_THREADS)
        })
}

/// Physical cores on this host, when the platform exposes them.
///
/// `available_parallelism` reports logical CPUs. On a 2 core, 4 thread laptop
/// that is 4, and whisper.cpp then oversubscribes the two real cores. The
/// thread benchmark on a 2 physical core host showed Base regressing at 4
/// threads, so the default follows physical cores and the environment variable
/// remains the override.
#[cfg(target_os = "linux")]
fn physical_core_count() -> Option<usize> {
    let text = std::fs::read_to_string("/proc/cpuinfo").ok()?;
    let mut cores = std::collections::HashSet::new();
    for block in text.split("\n\n") {
        let mut physical = None;
        let mut core = None;
        for line in block.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            match key.trim() {
                "physical id" => physical = Some(value.trim()),
                "core id" => core = Some(value.trim()),
                _ => {}
            }
        }
        if let (Some(physical), Some(core)) = (physical, core) {
            cores.insert((physical.to_string(), core.to_string()));
        }
    }
    (!cores.is_empty()).then_some(cores.len())
}

#[cfg(target_os = "macos")]
fn physical_core_count() -> Option<usize> {
    let output = std::process::Command::new("sysctl")
        .args(["-n", "hw.physicalcpu"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()?.trim().parse().ok()
}

#[cfg(target_os = "windows")]
fn physical_core_count() -> Option<usize> {
    use windows_sys::Win32::System::SystemInformation::{
        GetLogicalProcessorInformationEx, RelationProcessorCore,
        SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
    };

    let mut length = 0u32;
    // The first call reports the required buffer length and fails with
    // ERROR_INSUFFICIENT_BUFFER, which is expected.
    unsafe {
        GetLogicalProcessorInformationEx(RelationProcessorCore, std::ptr::null_mut(), &mut length);
    }
    if length == 0 {
        return None;
    }
    let mut buffer = vec![0u8; length as usize];
    let ok = unsafe {
        GetLogicalProcessorInformationEx(
            RelationProcessorCore,
            buffer.as_mut_ptr().cast(),
            &mut length,
        )
    };
    if ok == 0 {
        return None;
    }
    let mut offset = 0usize;
    let mut count = 0usize;
    while offset + std::mem::size_of::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>() <= length as usize
    {
        let info = unsafe {
            &*(buffer
                .as_ptr()
                .add(offset)
                .cast::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>())
        };
        if info.Relationship == RelationProcessorCore {
            count += 1;
        }
        if info.Size == 0 {
            break;
        }
        offset += info.Size as usize;
    }
    (count > 0).then_some(count)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn physical_core_count() -> Option<usize> {
    None
}

fn default_inference_threads() -> i32 {
    let logical = std::thread::available_parallelism().map_or(1, NonZeroUsize::get);
    let physical = physical_core_count()
        .filter(|count| *count > 0)
        .unwrap_or(logical);
    physical
        .min(logical)
        .clamp(1, MAX_INFERENCE_THREADS as usize) as i32
}

/// Parses `RUST_TRANSCRIPTION_CONTEXT_CACHE_SIZE`, clamped to 1..=2.
pub(crate) fn context_cache_size_from_env(value: Option<&str>) -> usize {
    value
        .and_then(|value| value.trim().parse::<usize>().ok())
        .map_or(MAX_CACHED_CONTEXTS, |size| {
            size.clamp(1, MAX_CACHED_CONTEXTS)
        })
}

struct CachedContext<T> {
    value: Arc<T>,
    last_used: u64,
}

/// A small least-recently-used cache. The previous `HashMap` evicted an
/// arbitrary key, so loading a third model could evict the model the next
/// request was about to use.
struct LruCache<T> {
    entries: HashMap<String, CachedContext<T>>,
    tick: u64,
    max_entries: usize,
}

impl<T> LruCache<T> {
    fn new(max_entries: usize) -> Self {
        Self {
            entries: HashMap::new(),
            tick: 0,
            max_entries: max_entries.max(1),
        }
    }

    fn get(&mut self, key: &str) -> Option<Arc<T>> {
        self.tick += 1;
        let tick = self.tick;
        let entry = self.entries.get_mut(key)?;
        entry.last_used = tick;
        Some(Arc::clone(&entry.value))
    }

    fn insert(&mut self, key: String, value: Arc<T>) {
        self.tick += 1;
        if !self.entries.contains_key(&key) && self.entries.len() >= self.max_entries {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(
            key,
            CachedContext {
                value,
                last_used: self.tick,
            },
        );
    }

    fn evict_prefix(&mut self, prefix: &str) {
        self.entries.retain(|key, _| !key.starts_with(prefix));
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

#[derive(Debug, Clone)]
pub struct TranscriptionInput {
    pub model: WhisperModel,
    pub model_path: PathBuf,
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    pub language: Option<String>,
    pub initial_prompt: Option<String>,
    pub device_id: Option<String>,
    pub hallucination_filter_enabled: bool,
}

#[derive(Debug, Clone)]
pub struct TranscriptionOutput {
    pub text: String,
    pub inference_device: String,
    pub segments: Vec<TranscriptionSegment>,
}

/// In-process metadata; the API maps it to its serializable SegmentResponse DTO.
#[derive(Debug, Clone)]
pub struct TranscriptionSegment {
    pub text: String,
    pub no_speech_prob: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputeDevice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone)]
struct ResolvedDevice {
    id: String,
    name: String,
    #[cfg(feature = "gpu")]
    gpu_device: i32,
}

/// Why a model validation did not complete.
///
/// A timeout is not a failed validation. The native load keeps running, and
/// the next status refresh can report `valid` once it lands. Marking the model
/// invalid on a slow disk hides a usable model behind a disabled picker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModelValidationError {
    TimedOut(Duration),
    Failed(String),
}

impl std::fmt::Display for ModelValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TimedOut(duration) => {
                write!(f, "model validation exceeded {}s", duration.as_secs())
            }
            Self::Failed(error) => f.write_str(error),
        }
    }
}

impl std::error::Error for ModelValidationError {}

#[derive(Clone)]
pub struct TranscriptionEngine {
    mode: ComputeMode,
    context_cache: Arc<Mutex<LruCache<WhisperContext>>>,
    /// Serializes context creation so two requests for the same model do not
    /// both load it while the first one is still building.
    creation_lock: Arc<Mutex<()>>,
    inference_timeout: Duration,
    inference_threads: i32,
}

impl TranscriptionEngine {
    pub fn new(mode: ComputeMode) -> Self {
        Self::with_limits(
            mode,
            inference_timeout_from_env(std::env::var(INFERENCE_TIMEOUT_ENV).ok().as_deref()),
            inference_threads_from_env(std::env::var(INFERENCE_THREADS_ENV).ok().as_deref()),
        )
    }

    pub fn with_limits(
        mode: ComputeMode,
        inference_timeout: Duration,
        inference_threads: i32,
    ) -> Self {
        Self {
            mode,
            context_cache: Arc::new(Mutex::new(LruCache::new(context_cache_size_from_env(
                std::env::var(CONTEXT_CACHE_SIZE_ENV).ok().as_deref(),
            )))),
            creation_lock: Arc::new(Mutex::new(())),
            inference_timeout,
            inference_threads: inference_threads.clamp(1, MAX_INFERENCE_THREADS),
        }
    }

    pub fn inference_timeout(&self) -> Duration {
        self.inference_timeout
    }

    pub fn inference_threads(&self) -> i32 {
        self.inference_threads
    }

    pub async fn transcribe(
        &self,
        input: TranscriptionInput,
        cancel: InferenceCancel,
    ) -> Result<TranscriptionOutput, String> {
        let engine = self.clone();
        // Start the deadline before the blocking task is queued, so a saturated
        // pool cannot spend the caller's bound before inference even starts.
        let deadline = InferenceDeadline::new(cancel, self.inference_timeout);
        tokio::task::spawn_blocking(move || {
            engine.transcribe_blocking_with_deadline(input, deadline)
        })
        .await
        .map_err(|err| format!("transcription task failed: {err}"))?
    }

    pub async fn list_devices(&self) -> Result<Vec<ComputeDevice>, String> {
        let engine = self.clone();
        tokio::task::spawn_blocking(move || engine.list_devices_blocking())
            .await
            .map_err(|err| format!("device listing task failed: {err}"))?
    }

    pub async fn validate_model(
        &self,
        model: WhisperModel,
        model_path: PathBuf,
    ) -> Result<bool, ModelValidationError> {
        let engine = self.clone();
        // A native model load cannot be interrupted, so bound the caller and let
        // the load finish in the background instead of blocking a settings refresh.
        match tokio::time::timeout(
            MODEL_VALIDATION_TIMEOUT,
            tokio::task::spawn_blocking(move || engine.validate_model_blocking(model, &model_path)),
        )
        .await
        {
            Ok(joined) => match joined {
                Ok(result) => result.map_err(ModelValidationError::Failed),
                Err(err) => Err(ModelValidationError::Failed(format!(
                    "model validation task failed: {err}"
                ))),
            },
            Err(_) => Err(ModelValidationError::TimedOut(MODEL_VALIDATION_TIMEOUT)),
        }
    }

    #[cfg(test)]
    fn transcribe_blocking(
        &self,
        input: TranscriptionInput,
        cancel: InferenceCancel,
    ) -> Result<TranscriptionOutput, String> {
        let deadline = InferenceDeadline::new(cancel, self.inference_timeout);
        self.transcribe_blocking_with_deadline(input, deadline)
    }

    fn transcribe_blocking_with_deadline(
        &self,
        input: TranscriptionInput,
        deadline: InferenceDeadline,
    ) -> Result<TranscriptionOutput, String> {
        let sample_rate = NonZeroU32::new(input.sample_rate)
            .ok_or_else(|| "sampleRate must be greater than 0".to_string())?;

        // Header validity must not depend on audio energy or the filter toggle.
        crate::audio::validate_sample_rates(input.sample_rate, 16_000)
            .map_err(|err| format!("unable to resample audio: {err}"))?;

        if input.samples.is_empty() {
            return Err("samples must not be empty".to_string());
        }

        let filtered_samples: Vec<f32> = input
            .samples
            .into_iter()
            .filter(|sample| sample.is_finite())
            .collect();

        if filtered_samples.is_empty() {
            return Err("no finite samples provided".to_string());
        }

        // A preference-controlled pre-inference energy gate prevents both
        // whisper.cpp and ONNX engines from turning a microphone floor into a
        // fabricated sentence. sherpa-onnx also exposes VAD, but this gate is
        // deterministic and applies before any model-specific runtime is
        // loaded.

        // A cancelled or expired finalize must not run the silence analysis or
        // report success just because the audio was silent enough to skip
        // inference.
        if let Some(reason) = deadline.abort_reason() {
            return Err(abort_message(reason, self.inference_timeout));
        }

        if input.hallucination_filter_enabled
            && is_near_silent(&filtered_samples, sample_rate, SILENCE_RMS_THRESHOLD)
        {
            // Tolerate device-resolution failures here: this branch returns an
            // empty transcript without running inference, so a transient
            // enumeration failure (common for ONNX/sherpa runtimes) or an
            // unresolvable device_id must not turn a should-be-empty result
            // into a hard error. The non-silent paths below still resolve the
            // device strictly and reject invalid IDs before real inference.
            let inference_device = if input.model.runs_on_cpu_only() {
                "CPU".to_string()
            } else {
                self.resolve_device_blocking(input.device_id.as_deref())
                    .map(|device| device.name)
                    .unwrap_or_else(|_| self.mode.label().to_string())
            };
            // Device resolution can block. A DELETE or a deadline that lands
            // while it runs must not turn into a successful empty transcript.
            if let Some(reason) = deadline.abort_reason() {
                return Err(abort_message(reason, self.inference_timeout));
            }
            return Ok(TranscriptionOutput {
                text: String::new(),
                inference_device,
                segments: Vec::new(),
            });
        }

        let processed =
            crate::audio::resample_to_rate(&filtered_samples, input.sample_rate, 16_000)
                .map_err(|err| format!("unable to resample audio: {err}"))?;

        // Parakeet and Canary run through model-specific ONNX Runtime engines
        // with their real feature extractors and decoders. The current ONNX
        // execution provider is CPU even when this is the GPU whisper sidecar;
        // still resolve the requested device so invalid IDs are rejected, but
        // report the device that actually performed inference.
        if input.model.is_onnx() {
            if let Some(reason) = deadline.abort_reason() {
                return Err(abort_message(reason, self.inference_timeout));
            }
            let _requested_device = self.resolve_device_blocking(input.device_id.as_deref())?;
            let text = match crate::onnx_inference::transcribe(
                input.model,
                &input.model_path,
                &processed,
                input.language.as_deref(),
                Some(&|| {
                    deadline
                        .abort_reason()
                        .map(|reason| abort_message(reason, self.inference_timeout))
                }),
            ) {
                Ok(text) => text,
                Err(err) => {
                    // ONNX Runtime inference is not interruptible, so a cancel
                    // or timeout that lands during it can only be reported once
                    // it returns, and it must win over the native error.
                    if let Some(reason) = deadline.abort_reason() {
                        return Err(abort_message(reason, self.inference_timeout));
                    }
                    return Err(err);
                }
            };
            if let Some(reason) = deadline.abort_reason() {
                return Err(abort_message(reason, self.inference_timeout));
            }
            return Ok(TranscriptionOutput {
                text,
                inference_device: input.model.fallback_device_label(self.mode).to_string(),
                segments: Vec::new(),
            });
        }

        let device_started = Instant::now();
        let device = self.resolve_device_blocking(input.device_id.as_deref())?;
        let device_elapsed = device_started.elapsed();

        let context_started = Instant::now();
        let (context, cache_hit) =
            self.context_for_model(&input.model_path, &device, Some(&deadline))?;
        let context_elapsed = context_started.elapsed();

        let state_started = Instant::now();
        if let Some(reason) = deadline.abort_reason() {
            return Err(abort_message(reason, self.inference_timeout));
        }
        let mut state = context
            .create_state()
            .map_err(|err| format!("failed to create whisper state: {err}"))?;
        let state_elapsed = state_started.elapsed();

        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.inference_threads);
        params.set_translate(false);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_no_context(true);
        // Whisper's no-speech probability and blank suppression complement the
        // energy gate for very quiet speech/noise at the edge of the threshold.
        params.set_no_speech_thold(0.6);
        params.set_suppress_blank(true);
        // Non-speech token suppression bans `" # ( ) * + / : ; < = > @ [ ] _`
        // and friends, which breaks dictated emails, times, URLs, and
        // quotes. whisper.cpp ships with it off for that reason.
        params.set_suppress_nst(false);

        // The only interruption whisper.cpp honours. It is sampled before each
        // graph computation, so a cancelled or timed-out request stops at the
        // next encoder or decoder step instead of running to completion.
        //
        // `set_abort_callback_safe` in the pinned whisper-rs 0.15.1 installs a
        // trampoline for the concrete closure type while storing a pointer to a
        // boxed trait object, so it calls the wrong type and returns garbage.
        // That aborted encoding on the first real request. The unsafe setters
        // paired with stack-owned probes are the correct form, and they do not
        // leak the box the safe setters abandon.
        let abort_probe = deadline.clone();
        let progress_probe = ProgressProbe {
            started: Instant::now(),
            first_callback_us: AtomicU64::new(0),
            bucket: AtomicU8::new(0),
            record_first_callback: std::env::var_os("RUST_TRANSCRIPTION_PRINT_TIMINGS").is_some(),
        };
        unsafe {
            params.set_abort_callback(Some(abort_callback));
            // The C API stores the pointer and hands it back read-only. The
            // callback never writes through it, so a mutable pointer is only
            // the ABI's shape, not permission to mutate.
            params.set_abort_callback_user_data(std::ptr::from_ref(&abort_probe).cast_mut().cast());
            params.set_progress_callback(Some(progress_callback));
            params.set_progress_callback_user_data(
                std::ptr::from_ref(&progress_probe).cast_mut().cast(),
            );
        }

        if let Some(language) = input
            .language
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            params.set_language(Some(language));
        }

        if let Some(prompt) = input
            .initial_prompt
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            let sanitized: String = prompt.matches(|ch| ch != '\0').collect();
            if !sanitized.is_empty() {
                params.set_initial_prompt(&sanitized);
            }
        }

        if let Some(reason) = deadline.abort_reason() {
            return Err(abort_message(reason, self.inference_timeout));
        }

        let inference_started = Instant::now();
        let inference_result = state.full(params, &processed);
        let inference_elapsed = inference_started.elapsed();
        let aborted = |reason: InferenceAbort| {
            tracing::warn!(
                model = input.model.as_slug(),
                device = %device.name,
                inference_ms = inference_elapsed.as_millis() as u64,
                timeout_ms = self.inference_timeout().as_millis() as u64,
                "whisper inference aborted"
            );
            abort_message(reason, self.inference_timeout)
        };

        if let Err(err) = inference_result {
            if let Some(reason) = deadline.abort_reason() {
                return Err(aborted(reason));
            }
            return Err(format!(
                "failed to run whisper inference after {}ms: {err}",
                inference_elapsed.as_millis()
            ));
        }

        // The abort callback is sampled only between graph steps, so a cancel
        // or deadline that lands after the last sample can still see a
        // successful decode. Do not return a transcript for a request that was
        // already abandoned.
        if let Some(reason) = deadline.abort_reason() {
            return Err(aborted(reason));
        }

        let (encoder_ms, decoder_ms) = encoder_decoder_ms(
            progress_probe.first_callback_us.load(Ordering::Relaxed),
            inference_elapsed,
        );

        print_benchmark_timings(&context);

        let (text, segments) = collect_transcription(&state)?;
        tracing::info!(
            model = input.model.as_slug(),
            device = %device.name,
            threads = self.inference_threads(),
            cache_hit,
            audio_ms = (processed.len() as u64 * 1000) / 16_000,
            device_ms = device_elapsed.as_millis() as u64,
            context_ms = context_elapsed.as_millis() as u64,
            state_ms = state_elapsed.as_millis() as u64,
            inference_ms = inference_elapsed.as_millis() as u64,
            encoder_ms,
            decoder_ms,
            "whisper inference finished"
        );
        let inference_device = device.name.clone();

        Ok(TranscriptionOutput {
            text,
            inference_device,
            segments,
        })
    }

    fn validate_model_blocking(
        &self,
        model: WhisperModel,
        model_path: &Path,
    ) -> Result<bool, String> {
        if !model_path.exists() {
            return Ok(false);
        }

        if model.is_onnx() {
            // Validation loads every graph through ONNX Runtime and then builds
            // the architecture-specific runtime, rejecting malformed weights,
            // missing tokenizers, and mismatched artifact sets.
            return crate::onnx_inference::validate_model(model, model_path);
        }

        let device = self.resolve_device_blocking(None)?;
        // Route validation through the same cache inference uses. Before this,
        // every readiness check loaded a second full context and dropped it, so
        // a recording loaded the model once to validate and again to infer, and
        // a settings refresh loaded every downloaded model at once.
        self.context_for_model(model_path, &device, None)
            .map(|_| true)
    }

    /// Identity of the file on disk, so a replaced model cannot be validated or
    /// inferred through a context that loaded the previous bytes. Timestamps
    /// alone can be preserved across a copy, so the stamp also covers the
    /// creation time and a digest of the first and last 64 KiB. Hashing a 1 to
    /// 3 GB blob in full would add seconds to every cache lookup.
    fn model_file_stamp(model_path: &Path) -> Result<String, String> {
        let metadata = std::fs::metadata(model_path)
            .map_err(|err| format!("failed to read model metadata: {err}"))?;
        let nanos = |time: std::io::Result<std::time::SystemTime>| {
            time.ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_nanos())
                .unwrap_or_default()
        };
        Ok(format!(
            "{}:{}:{}:{}",
            metadata.len(),
            nanos(metadata.modified()),
            nanos(metadata.created()),
            Self::sample_digest(model_path)?
        ))
    }

    fn sample_digest(model_path: &Path) -> Result<String, String> {
        use sha2::{Digest, Sha256};
        use std::fmt::Write as _;
        use std::io::{Read, Seek, SeekFrom};

        const SAMPLE_BYTES: u64 = 64 * 1024;
        let mut file = std::fs::File::open(model_path)
            .map_err(|err| format!("failed to open model for hashing: {err}"))?;
        let len = file
            .metadata()
            .map_err(|err| format!("failed to read model metadata: {err}"))?
            .len();
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; SAMPLE_BYTES as usize];
        let head_len = len.min(SAMPLE_BYTES) as usize;
        file.read_exact(&mut buffer[..head_len])
            .map_err(|err| format!("failed to read model head: {err}"))?;
        hasher.update(&buffer[..head_len]);
        if len > SAMPLE_BYTES {
            file.seek(SeekFrom::Start(len - SAMPLE_BYTES))
                .map_err(|err| format!("failed to seek model tail: {err}"))?;
            file.read_exact(&mut buffer)
                .map_err(|err| format!("failed to read model tail: {err}"))?;
            hasher.update(&buffer);
        }
        let digest = hasher.finalize();
        let mut prefix = String::with_capacity(16);
        for byte in &digest[..8] {
            let _ = write!(prefix, "{byte:02x}");
        }
        Ok(prefix)
    }

    fn lock_creation(
        &self,
        deadline: Option<&InferenceDeadline>,
    ) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        let Some(deadline) = deadline else {
            return self
                .creation_lock
                .lock()
                .map_err(|_| "context creation lock poisoned".to_string());
        };
        // Validation or another loader can hold the creation lock across a
        // native load. A deadline-bound request must not block behind it, so
        // poll the lock and return the abort as soon as the deadline expires.
        loop {
            match self.creation_lock.try_lock() {
                Ok(guard) => return Ok(guard),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if let Some(reason) = deadline.abort_reason() {
                        return Err(abort_message(reason, self.inference_timeout));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    return Err("context creation lock poisoned".to_string());
                }
            }
        }
    }

    fn context_for_model(
        &self,
        model_path: &Path,
        device: &ResolvedDevice,
        deadline: Option<&InferenceDeadline>,
    ) -> Result<(Arc<WhisperContext>, bool), String> {
        let model_key = model_path
            .to_str()
            .ok_or_else(|| "model path is not valid UTF-8".to_string())?
            .to_string();
        let key = format!(
            "{model_key}#{}#{}",
            device.id,
            Self::model_file_stamp(model_path)?
        );

        if let Some(existing) = self.cached_context(&key)? {
            return Ok((existing, true));
        }

        // Two concurrent requests for the same model used to both load it, and
        // the loser's context was then dropped. Serialize creation and re-check
        // so the model is loaded once.
        let creation = self.lock_creation(deadline)?;
        if let Some(existing) = self.cached_context(&key)? {
            return Ok((existing, true));
        }
        if let Some(reason) = deadline.and_then(InferenceDeadline::abort_reason) {
            return Err(abort_message(reason, self.inference_timeout));
        }
        drop(creation);

        let params = self.context_params(device)?;
        let Some(deadline) = deadline else {
            let _creation = self.lock_creation(None)?;
            if let Some(existing) = self.cached_context(&key)? {
                return Ok((existing, true));
            }
            let context = Arc::new(
                WhisperContext::new_with_params(&model_key, params)
                    .map_err(|err| format!("failed to initialize whisper context: {err}"))?,
            );
            Self::store_context_in(&self.context_cache, key, model_path, context.clone())?;
            return Ok((context, false));
        };

        // A cold load of a 1 to 3 GB model can outlast the inference deadline.
        // Load it on its own thread so the request returns at the deadline. The
        // loader re-checks the cache under the creation lock and stores the
        // context when it finishes, so a timed-out load is not wasted and a
        // second request never loads the same model twice.
        let (sender, receiver) = std::sync::mpsc::channel();
        let cache = Arc::clone(&self.context_cache);
        let creation = Arc::clone(&self.creation_lock);
        let path = model_path.to_path_buf();
        let load_key = key.clone();
        std::thread::spawn(move || {
            let result = (|| -> Result<Arc<WhisperContext>, String> {
                let _creation = creation
                    .lock()
                    .map_err(|_| "context creation lock poisoned".to_string())?;
                if let Some(existing) = cache
                    .lock()
                    .map_err(|_| "context cache lock poisoned".to_string())?
                    .get(&load_key)
                {
                    return Ok(existing);
                }
                let context = Arc::new(
                    WhisperContext::new_with_params(&model_key, params)
                        .map_err(|err| format!("failed to initialize whisper context: {err}"))?,
                );
                TranscriptionEngine::store_context_in(&cache, load_key, &path, context.clone())?;
                Ok(context)
            })();
            let _ = sender.send(result);
        });

        match receiver.recv_timeout(deadline.remaining()) {
            Ok(Ok(context)) => Ok((context, false)),
            Ok(Err(err)) => Err(err),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                let reason = deadline.abort_reason().unwrap_or(InferenceAbort::TimedOut);
                Err(abort_message(reason, self.inference_timeout))
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err("whisper context loader stopped without a result".to_string())
            }
        }
    }

    fn cached_context(&self, key: &str) -> Result<Option<Arc<WhisperContext>>, String> {
        Ok(self
            .context_cache
            .lock()
            .map_err(|_| "context cache lock poisoned".to_string())?
            .get(key))
    }

    pub fn evict_context(&self, model_path: &Path) {
        let Some(model_key) = model_path.to_str() else {
            return;
        };
        let prefix = format!("{model_key}#");
        if let Ok(mut cache) = self.context_cache.lock() {
            cache.evict_prefix(&prefix);
        }
    }

    fn store_context_in(
        cache: &Mutex<LruCache<WhisperContext>>,
        key: String,
        model_path: &Path,
        context: Arc<WhisperContext>,
    ) -> Result<(), String> {
        let mut cache = cache
            .lock()
            .map_err(|_| "context cache lock poisoned".to_string())?;
        // A delete can remove the file while this context loads. Check under
        // the same lock eviction takes, so a deleted model is never re-cached.
        if !model_path.exists() {
            return Ok(());
        }
        cache.insert(key, context);
        Ok(())
    }

    fn context_params(
        &self,
        device: &ResolvedDevice,
    ) -> Result<WhisperContextParameters<'static>, String> {
        let mut params = WhisperContextParameters::default();
        match self.mode {
            ComputeMode::Cpu => {
                let _ = device;
                params.use_gpu(false);
                Ok(params)
            }
            ComputeMode::Gpu => {
                #[cfg(feature = "gpu")]
                {
                    params.use_gpu(true);
                    params.gpu_device(device.gpu_device);
                    Ok(params)
                }

                #[cfg(not(feature = "gpu"))]
                {
                    Err("gpu mode requested but binary was built without gpu feature".to_string())
                }
            }
        }
    }

    fn list_devices_blocking(&self) -> Result<Vec<ComputeDevice>, String> {
        match self.mode {
            ComputeMode::Cpu => Ok(vec![ComputeDevice {
                id: "cpu:0".to_string(),
                name: "CPU".to_string(),
            }]),
            ComputeMode::Gpu => {
                #[cfg(feature = "gpu")]
                {
                    list_gpu_devices()
                }

                #[cfg(not(feature = "gpu"))]
                {
                    Err("gpu mode requested but binary was built without gpu feature".to_string())
                }
            }
        }
    }

    fn resolve_device_blocking(
        &self,
        requested_device_id: Option<&str>,
    ) -> Result<ResolvedDevice, String> {
        let devices = self.list_devices_blocking()?;
        if devices.is_empty() {
            return Err(format!("no {} devices available", self.mode.as_str()));
        }

        let selected = if let Some(device_id) = requested_device_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            devices
                .into_iter()
                .find(|device| device.id == device_id)
                .ok_or_else(|| format!("unsupported deviceId '{device_id}'"))?
        } else {
            devices
                .into_iter()
                .next()
                .expect("checked non-empty devices")
        };

        match self.mode {
            ComputeMode::Cpu => {
                #[cfg(feature = "gpu")]
                {
                    Ok(ResolvedDevice {
                        id: selected.id,
                        name: selected.name,
                        gpu_device: 0,
                    })
                }

                #[cfg(not(feature = "gpu"))]
                {
                    Ok(ResolvedDevice {
                        id: selected.id,
                        name: selected.name,
                    })
                }
            }
            ComputeMode::Gpu => {
                #[cfg(feature = "gpu")]
                {
                    let (_, index) = selected
                        .id
                        .split_once(':')
                        .ok_or_else(|| format!("invalid gpu device id '{}'", selected.id))?;
                    let gpu_device = index
                        .parse::<i32>()
                        .map_err(|_| format!("invalid gpu device id '{}'", selected.id))?;

                    Ok(ResolvedDevice {
                        id: selected.id,
                        name: selected.name,
                        gpu_device,
                    })
                }

                #[cfg(not(feature = "gpu"))]
                {
                    Err("gpu mode requested but binary was built without gpu feature".to_string())
                }
            }
        }
    }
}

fn encoder_decoder_ms(first_callback_us: u64, inference: Duration) -> (u64, u64) {
    if first_callback_us == 0 {
        (0, 0)
    } else {
        (
            first_callback_us / 1000,
            (inference.as_micros() as u64).saturating_sub(first_callback_us) / 1000,
        )
    }
}

fn print_benchmark_timings(context: &WhisperContext) {
    if std::env::var_os("RUST_TRANSCRIPTION_PRINT_TIMINGS").is_some() {
        context.print_timings();
    }
}

fn collect_transcription(
    state: &whisper_rs::WhisperState,
) -> Result<(String, Vec<TranscriptionSegment>), String> {
    let mut transcript = String::default();
    let mut segments = Vec::default();

    for segment in state.as_iter() {
        let piece = match segment.to_str() {
            Ok(value) => value.trim().to_string(),
            Err(WhisperError::InvalidUtf8 { .. }) => segment
                .to_str_lossy()
                .map(|value| value.trim().to_string())
                .unwrap_or_default(),
            Err(err) => return Err(format!("failed to read whisper segment: {err}")),
        };

        let no_speech_prob = segment.no_speech_probability();
        segments.push(TranscriptionSegment {
            text: piece.clone(),
            no_speech_prob,
        });

        if piece.is_empty() {
            continue;
        }

        if !transcript.is_empty() {
            transcript.push(' ');
        }

        transcript.push_str(&piece);
    }

    Ok((transcript.trim().to_string(), segments))
}

/// Fraction of loud windows a clip needs before it counts as speech rather than
/// noise.
///
/// Judging a whole clip by its average RMS let long pauses hide a quiet but real
/// utterance, which then came back as an empty transcript, so the gate moved to
/// ~300 ms windows. Requiring *every* window to be quiet went too far the other
/// way: one click -- a mic hot-plug, a notification chime -- inside an otherwise
/// silent minute was enough to send the clip to the decoder, which is the
/// fabricated sentence this gate exists to prevent. A single loud window among
/// many is a transient, not speech, so near-silence is decided by the fraction of
/// loud windows rather than by whether any one of them is loud.
///
/// This also absorbs the short trailing chunk `chunks` produces, whose RMS has
/// roughly the square-root-of-N higher variance than a full window: one extra
/// loud window at the end of a long clip stays well inside this fraction.
const MIN_SPEECH_WINDOW_FRACTION: f64 = 0.02;

/// Loud windows a clip always counts as speech, whatever its length.
///
/// The fraction alone scales the speech a clip needs with the number of windows
/// in it, so the same two-second utterance is 1 window in 34 at fifteen seconds
/// -- kept -- and 7 windows in 1000 at five minutes, where 0.02 asks for twenty
/// and the clip is dropped with an empty transcript and no visible reason. The
/// floor is what makes the gate independent of how long the hotkey was held:
/// once more than one window is loud, that is a person talking, not a hot-plug
/// click, and how long they were silent afterwards cannot change it.
const MIN_SPEECH_WINDOWS: u64 = 2;

/// True when too little of the clip is loud to be speech.
///
/// A window of only non-finite samples counts as quiet, so a clip the filter in
/// `transcribe` has already emptied is reported as silence rather than panicking
/// on a zero count.
pub(crate) fn is_near_silent(samples: &[f32], sample_rate: NonZeroU32, threshold: f32) -> bool {
    let window = ((f64::from(sample_rate.get()) * SILENCE_WINDOW_SECONDS) as usize).max(1);
    let threshold_squared = f64::from(threshold) * f64::from(threshold);
    let mut window_count = 0_u64;
    let mut loud_windows = 0_u64;
    for chunk in samples.chunks(window) {
        window_count += 1;
        let (sum_squares, count) = chunk.iter().filter(|sample| sample.is_finite()).fold(
            (0.0_f64, 0_u64),
            |(sum, count), sample| {
                let value = f64::from(*sample);
                (sum + value * value, count + 1)
            },
        );
        if count > 0 && sum_squares / (count as f64) >= threshold_squared {
            loud_windows += 1;
        }
    }
    if window_count == 0 || loud_windows == 0 {
        return true;
    }
    // One loud window is still judged against the fraction, which is what keeps
    // a transient inside a silent minute out of the decoder. More than one is
    // speech on any timeline.
    if loud_windows >= MIN_SPEECH_WINDOWS {
        return false;
    }
    (loud_windows as f64) / (window_count as f64) < MIN_SPEECH_WINDOW_FRACTION
}

pub fn ensure_gpu_runtime_available() -> Result<(), String> {
    #[cfg(feature = "gpu")]
    {
        if list_gpu_devices()?.is_empty() {
            return Err("no GPU-capable backend detected".to_string());
        }

        return Ok(());
    }

    #[cfg(not(feature = "gpu"))]
    {
        Err("gpu runtime check requested but gpu feature is not enabled".to_string())
    }
}

#[cfg(feature = "gpu")]
fn list_gpu_devices() -> Result<Vec<ComputeDevice>, String> {
    let mut devices = Vec::new();
    let mut gpu_index = 0usize;

    for index in 0..unsafe { whisper_rs::whisper_rs_sys::ggml_backend_dev_count() } {
        let device = unsafe { whisper_rs::whisper_rs_sys::ggml_backend_dev_get(index) };
        if device.is_null() {
            continue;
        }

        let device_type = unsafe { whisper_rs::whisper_rs_sys::ggml_backend_dev_type(device) };
        if device_type
            != whisper_rs::whisper_rs_sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_GPU
        {
            continue;
        }

        devices.push(ComputeDevice {
            id: format!("gpu:{gpu_index}"),
            name: describe_gpu_device(device),
        });
        gpu_index += 1;
    }

    Ok(devices)
}

#[cfg(feature = "gpu")]
fn describe_gpu_device(device: whisper_rs::whisper_rs_sys::ggml_backend_dev_t) -> String {
    let description = unsafe {
        c_string(whisper_rs::whisper_rs_sys::ggml_backend_dev_description(
            device,
        ))
    };
    let name = unsafe { c_string(whisper_rs::whisper_rs_sys::ggml_backend_dev_name(device)) };
    let backend = unsafe {
        let registry = whisper_rs::whisper_rs_sys::ggml_backend_dev_backend_reg(device);
        if registry.is_null() {
            None
        } else {
            c_string(whisper_rs::whisper_rs_sys::ggml_backend_reg_name(registry))
        }
    };

    let label = description
        .filter(|value| !value.is_empty())
        .or(name)
        .unwrap_or_else(|| "GPU".to_string());

    match backend {
        Some(backend_name)
            if !backend_name.is_empty() && !backend_name.eq_ignore_ascii_case(&label) =>
        {
            format!("{label} ({backend_name})")
        }
        _ => label,
    }
}

#[cfg(feature = "gpu")]
unsafe fn c_string(ptr: *const std::os::raw::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }

    CStr::from_ptr(ptr)
        .to_str()
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod filter_contract_tests {
    use super::*;

    fn quiet_input(model: WhisperModel, enabled: bool, sample_rate: u32) -> TranscriptionInput {
        TranscriptionInput {
            model,
            model_path: PathBuf::from("must-not-load-this-model.bin"),
            samples: vec![0.0; 160],
            sample_rate,
            language: None,
            initial_prompt: None,
            device_id: Some("invalid-test-device".to_string()),
            hallucination_filter_enabled: enabled,
        }
    }

    #[test]
    fn enabled_filter_returns_empty_without_loading_whisper_or_onnx() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        for model in [WhisperModel::Tiny, WhisperModel::ParakeetCtc06B] {
            let output = engine
                .transcribe_blocking(quiet_input(model, true, 16_000), InferenceCancel::default())
                .unwrap();
            assert!(output.text.is_empty());
            assert!(output.segments.is_empty());
        }
    }

    #[test]
    fn disabled_filter_does_not_short_circuit_silent_inference() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        for model in [WhisperModel::Tiny, WhisperModel::ParakeetCtc06B] {
            let error = engine
                .transcribe_blocking(
                    quiet_input(model, false, 16_000),
                    InferenceCancel::default(),
                )
                .unwrap_err();
            // The invalid device stops this test before model loading, proving
            // the ordinary inference path was reached rather than silence-gated.
            assert!(error.contains("unsupported deviceId"), "{error}");
        }
    }

    const RATE_16K: NonZeroU32 = NonZeroU32::new(16_000).unwrap();

    #[test]
    fn near_silent_when_too_few_windows_are_loud() {
        assert!(is_near_silent(&[], RATE_16K, SILENCE_RMS_THRESHOLD));
        assert!(is_near_silent(
            &[0.001; 16_000],
            RATE_16K,
            SILENCE_RMS_THRESHOLD
        ));

        // 0.3 s at 0.01 RMS inside 10 s of silence averages below the
        // threshold over the whole clip, yet it is real speech: 1 loud window
        // out of 34 is above the fraction, so it is not gated.
        let mut burst = vec![0.0_f32; 16_000 * 10];
        burst[..4_800].fill(0.01);
        assert!(!is_near_silent(&burst, RATE_16K, SILENCE_RMS_THRESHOLD));
    }

    #[test]
    fn a_single_transient_does_not_send_a_silent_clip_to_the_decoder() {
        // A mic hot-plug or a notification chime inside an otherwise silent
        // minute. One loud window out of 200 is a transient, and sending this to
        // the decoder is the fabricated sentence the gate exists to prevent --
        // with non-speech token suppression off, which is required for dictated
        // emails, times and URLs, the decoder is free to emit bracket noise.
        let mut samples = vec![0.0_f32; 16_000 * 60];
        samples[8_000..8_400].fill(0.05);
        assert!(is_near_silent(&samples, RATE_16K, SILENCE_RMS_THRESHOLD));
    }

    #[test]
    fn speech_spanning_many_windows_is_not_gated() {
        // The other half of the fraction rule: a real utterance spread across
        // the clip has to survive the gate, however quiet it is.
        let mut samples = vec![0.0_f32; 16_000 * 10];
        for chunk_start in (0..16_000 * 10).step_by(4_800) {
            let end = (chunk_start + 4_800).min(16_000 * 10);
            for value in &mut samples[chunk_start..end] {
                *value = 0.004;
            }
        }
        assert!(!is_near_silent(&samples, RATE_16K, SILENCE_RMS_THRESHOLD));
    }

    #[test]
    fn a_fixed_utterance_is_kept_however_long_the_clip_runs_on() {
        // Two seconds of speech at the start of a five-minute recording. The
        // fraction gate scales what a clip needs with its length: 0.02 of 1000
        // windows is twenty windows, six seconds, so this was dropped and the
        // transcript came back empty with nothing inserted and no reason shown.
        // The same utterance at fifteen seconds is 7 windows of 34, well inside
        // 2%, so the gate kept it and dropped the long one — the user could not
        // tell which part of the rule decided it. More than one loud window is
        // speech on any timeline.
        let mut samples = vec![0.0_f32; 16_000 * 300];
        samples[..32_000].fill(0.01);

        assert!(!is_near_silent(&samples, RATE_16K, SILENCE_RMS_THRESHOLD));
    }

    #[test]
    fn the_same_utterance_is_kept_at_every_length() {
        // The floor has to be the rule rather than a special case, so the same
        // two seconds of speech is judged the same whether it sits in a short
        // clip or a long one.
        for seconds in [15_usize, 60, 300] {
            let mut samples = vec![0.0_f32; 16_000 * seconds];
            samples[..32_000].fill(0.01);
            assert!(
                !is_near_silent(&samples, RATE_16K, SILENCE_RMS_THRESHOLD),
                "{seconds}s of clip holding two seconds of speech was gated as near-silent"
            );
        }
    }

    #[test]
    fn near_silent_window_is_300_ms_at_any_sample_rate() {
        // 4,800 samples at 0.003 RMS fill a 300 ms window at 16 kHz, but are
        // only 100 ms of one at 48 kHz, where the window average is too quiet.
        let mut samples = vec![0.0_f32; 48_000 * 5];
        samples[..4_800].fill(0.003);
        assert!(!is_near_silent(&samples, RATE_16K, SILENCE_RMS_THRESHOLD));
        let rate_48k = NonZeroU32::new(48_000).unwrap();
        assert!(is_near_silent(&samples, rate_48k, SILENCE_RMS_THRESHOLD));
    }

    #[test]
    fn zero_sample_rate_is_rejected_before_the_silence_gate() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        let error = engine
            .transcribe_blocking(
                quiet_input(WhisperModel::Tiny, true, 0),
                InferenceCancel::default(),
            )
            .unwrap_err();
        assert!(
            error.contains("sampleRate must be greater than 0"),
            "{error}"
        );
    }

    #[test]
    fn silence_cannot_bypass_sample_rate_validation() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        for model in [WhisperModel::Tiny, WhisperModel::ParakeetCtc06B] {
            for enabled in [true, false] {
                for rate in [1, 7_999, 384_001, u32::MAX] {
                    let error = engine
                        .transcribe_blocking(
                            quiet_input(model, enabled, rate),
                            InferenceCancel::default(),
                        )
                        .unwrap_err();
                    assert!(error.contains("unsupported sample rate"), "{error}");
                }
            }
        }
    }
}

#[cfg(test)]
mod inference_limit_tests {
    use super::*;

    #[test]
    fn inference_timeout_defaults_below_the_desktop_outer_bound() {
        // The desktop stops waiting at 90 s. A sidecar deadline at or above that
        // can never return its own error first, which is the bug this guards.
        assert!(DEFAULT_INFERENCE_TIMEOUT < Duration::from_secs(90));
        assert_eq!(inference_timeout_from_env(None), DEFAULT_INFERENCE_TIMEOUT);
    }

    #[test]
    fn inference_timeout_reads_and_clamps_the_environment() {
        assert_eq!(
            inference_timeout_from_env(Some("30000")),
            Duration::from_secs(30)
        );
        assert_eq!(
            inference_timeout_from_env(Some(" 45000 ")),
            Duration::from_secs(45)
        );
        // A zero or absurd value must not disable the deadline or exceed it.
        assert_eq!(
            inference_timeout_from_env(Some("0")),
            Duration::from_secs(1)
        );
        assert_eq!(
            inference_timeout_from_env(Some("99999999")),
            Duration::from_secs(600)
        );
        // Garbage falls back to the default rather than to no deadline.
        assert_eq!(
            inference_timeout_from_env(Some("soon")),
            DEFAULT_INFERENCE_TIMEOUT
        );
    }

    #[test]
    fn inference_threads_reads_and_clamps_the_environment() {
        for (value, expected) in [("1", 1), ("2", 2), ("4", 4), ("0", 1), ("99", 4)] {
            assert_eq!(inference_threads_from_env(Some(value)), expected);
        }
        let default = inference_threads_from_env(None);
        assert!((1..=MAX_INFERENCE_THREADS).contains(&default));
    }

    #[test]
    fn context_cache_size_reads_and_clamps_the_environment() {
        for (value, expected) in [
            (None, MAX_CACHED_CONTEXTS),
            (Some("1"), 1),
            (Some("2"), 2),
            (Some("0"), 1),
            (Some("99"), MAX_CACHED_CONTEXTS),
            (Some("soon"), MAX_CACHED_CONTEXTS),
        ] {
            assert_eq!(context_cache_size_from_env(value), expected);
        }
    }

    #[test]
    fn lru_cache_evicts_the_least_recently_used() {
        let mut cache = LruCache::new(2);
        cache.insert("a".to_string(), Arc::new(1_u8));
        cache.insert("b".to_string(), Arc::new(2_u8));
        assert!(cache.get("a").is_some());
        cache.insert("c".to_string(), Arc::new(3_u8));

        assert_eq!(cache.len(), 2);
        assert!(
            cache.get("b").is_none(),
            "the least recently used entry stays"
        );
        assert!(cache.get("a").is_some());
        assert!(cache.get("c").is_some());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn physical_core_count_reports_a_positive_count_or_none() {
        if let Some(count) = physical_core_count() {
            assert!(count >= 1);
        }
    }

    #[test]
    fn a_cancelled_finalize_does_not_load_a_context() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        let device = engine.resolve_device_blocking(None).unwrap();
        let path =
            std::env::temp_dir().join(format!("mausvoice-cancel-load-{}.bin", std::process::id()));
        std::fs::write(&path, b"not a model").unwrap();
        let cancel = InferenceCancel::default();
        cancel.cancel();
        let deadline = InferenceDeadline::new(cancel, Duration::from_secs(60));
        let error = match engine.context_for_model(&path, &device, Some(&deadline)) {
            Ok(_) => panic!("a cancelled finalize loaded a context"),
            Err(error) => error,
        };
        let _ = std::fs::remove_file(&path);
        assert!(error.contains("cancelled"), "{error}");
    }

    #[test]
    fn a_cancelled_onnx_transcription_never_reaches_the_runtime() {
        let engine = TranscriptionEngine::new(ComputeMode::Cpu);
        let cancel = InferenceCancel::default();
        cancel.cancel();
        let input = TranscriptionInput {
            model: WhisperModel::ParakeetCtc06B,
            model_path: std::env::temp_dir().join("mausvoice-missing-onnx-model"),
            samples: vec![0.5f32; 16_000],
            sample_rate: 16_000,
            language: None,
            initial_prompt: None,
            device_id: None,
            hallucination_filter_enabled: false,
        };
        let error = match engine.transcribe_blocking(input, cancel) {
            Ok(_) => panic!("a cancelled ONNX job reached the runtime"),
            Err(error) => error,
        };
        assert!(error.contains("cancelled"), "{error}");
    }

    #[test]
    fn onnx_cancel_after_the_runtime_lock_returns_before_inference() {
        let model_path = std::env::temp_dir().join("mausvoice-missing-onnx-model.onnx");
        let result = crate::onnx_inference::transcribe(
            WhisperModel::ParakeetCtc06B,
            &model_path,
            &[0.5f32; 16_000],
            None,
            Some(&|| Some("inference cancelled by the client".to_string())),
        );
        assert_eq!(result.unwrap_err(), "inference cancelled by the client");
    }

    #[test]
    fn cancel_flag_is_visible_to_the_abort_probe() {
        let cancel = InferenceCancel::default();
        let deadline = InferenceDeadline::new(cancel.clone(), Duration::from_secs(60));
        assert_eq!(deadline.abort_reason(), None);
        cancel.cancel();
        assert_eq!(deadline.abort_reason(), Some(InferenceAbort::Cancelled));
    }

    #[test]
    fn elapsed_deadline_reports_a_timeout() {
        let deadline = InferenceDeadline::new(InferenceCancel::default(), Duration::ZERO);
        assert_eq!(deadline.abort_reason(), Some(InferenceAbort::TimedOut));
    }

    #[test]
    fn abort_messages_name_the_failure_and_the_bound() {
        assert_eq!(
            abort_message(InferenceAbort::TimedOut, Duration::from_secs(75)),
            "inference timed out after 75000ms"
        );
        assert_eq!(
            abort_message(InferenceAbort::Cancelled, Duration::from_secs(75)),
            "inference cancelled by the client"
        );
    }

    #[test]
    fn engine_clamps_the_thread_count_it_reports() {
        let engine =
            TranscriptionEngine::with_limits(ComputeMode::Cpu, Duration::from_secs(75), 99);
        assert_eq!(engine.inference_threads(), MAX_INFERENCE_THREADS);
        assert_eq!(engine.inference_timeout(), Duration::from_secs(75));
    }

    #[test]
    fn model_file_stamp_changes_when_the_file_is_replaced() {
        let path =
            std::env::temp_dir().join(format!("mausvoice-model-stamp-{}.bin", std::process::id()));
        std::fs::write(&path, b"first").unwrap();
        let first = TranscriptionEngine::model_file_stamp(&path).unwrap();
        std::fs::write(&path, b"second-bytes").unwrap();
        let second = TranscriptionEngine::model_file_stamp(&path).unwrap();
        std::fs::remove_file(&path).ok();
        assert_ne!(first, second);
    }

    #[test]
    fn model_file_stamp_changes_when_bytes_change_with_the_same_size_and_mtime() {
        let path = std::env::temp_dir().join(format!(
            "mausvoice-model-stamp-same-{}.bin",
            std::process::id()
        ));
        let fixed = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let write = |bytes: &[u8]| {
            std::fs::write(&path, bytes).unwrap();
            let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_times(std::fs::FileTimes::new().set_modified(fixed))
                .unwrap();
        };
        write(b"aaaa");
        let first = TranscriptionEngine::model_file_stamp(&path).unwrap();
        write(b"bbbb");
        let second = TranscriptionEngine::model_file_stamp(&path).unwrap();
        std::fs::remove_file(&path).ok();
        assert_ne!(first, second);
    }
}
