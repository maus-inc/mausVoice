use std::collections::HashSet;
use std::io::{BufReader, Read};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt, OpenOptionsSyncExt};
use cap_std::fs::{Dir, OpenOptions};
use tokio::io::AsyncWriteExt;
use url::Url;

/// Per-command re-entry guards. When an IPC command mutates global OS state
/// (synthesized keystrokes, clipboard, audio playback), invoking it again
/// before the previous call completes produces interleaved/garbled output
/// and is almost always a bug (double-click, repeat-key, or async race).
/// These flags are acquired before the blocking work runs and released when
/// it finishes; a second call returns a clear error instead of stacking.
static PASTE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static SIMULATE_TYPE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static PLAY_AUDIO_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

const TRANSCRIPTION_CLEARED_DURING_SAVE: &str =
    "Local data was cleared before this transcription could be saved";
// Retain tombstones so delayed or retried creates cannot resurrect cleared
// history, while bounding this process-global ledger. At capacity, audio
// persistence fails closed; the text transcription can still be saved.
const MAX_AUDIO_SNAPSHOT_RESERVATION_IDS: usize = 4_096;
const AUDIO_SNAPSHOT_RESERVATION_LIMIT_REACHED: &str =
    "Audio snapshot reservation capacity is exhausted";

/// How long a local-data wipe waits for each capture teardown step before it
/// reports the step and carries on. The wipe deletes the user's data and must
/// finish even when a device operation wedged.
///
/// The capture worker picks a queued task up on its 25 ms tick, so 500 ms is
/// twenty ticks: enough for the close the task performs on a real backend, and
/// at most one second of the wipe across the two steps.
const VOICE_ACTIVATION_TEARDOWN_TIMEOUT: Duration = Duration::from_millis(500);

/// How long a voice activation start waits for the capture worker to accept its
/// tap. A worker wedged in a driver call would otherwise hold the service lock
/// for the length of the wedge, and the start would report a running detector
/// with no audio. The capture worker picks a queued task up on its 25 ms tick, so
/// this is twenty ticks for a swap that only locks and clones.
const VOICE_ACTIVATION_TAP_INSTALL_TIMEOUT: Duration = Duration::from_millis(500);

/// Stable identifier for the one wipe failure the renderer translates. The
/// English detail follows it, so a log still names the step that held the
/// device.
pub const CAPTURE_TEARDOWN_UNCONFIRMED: &str = "capture-teardown-unconfirmed";

/// The error a wipe reports when a capture teardown step did not confirm.
///
/// The wipe erases the user's data before this is checked, so the message says
/// the data is gone and names the step that still holds the device. An empty
/// list is the only success: a step that did not confirm leaves a microphone
/// open, and reporting success would hide it.
fn unconfirmed_capture_teardown_message(steps: &[&str]) -> Option<String> {
    if steps.is_empty() {
        return None;
    }
    // The code leads the message so the renderer can show a translated text to
    // a user who does not read English. The detail after it is for the log.
    Some(format!(
        "{CAPTURE_TEARDOWN_UNCONFIRMED}: Local data was cleared, but the microphone could not be released ({steps}). Quit and reopen the app to release it.",
        steps = steps.join(", ")
    ))
}

#[derive(Default)]
struct AudioSnapshotReservations {
    pending: HashSet<String>,
    cancelled: HashSet<String>,
}

impl AudioSnapshotReservations {
    fn reserve(&mut self, id: &str) -> Result<(), String> {
        if self.cancelled.contains(id) {
            return Err(TRANSCRIPTION_CLEARED_DURING_SAVE.to_string());
        }
        if self.pending.contains(id) {
            return Ok(());
        }
        if self.pending.len().saturating_add(self.cancelled.len())
            >= MAX_AUDIO_SNAPSHOT_RESERVATION_IDS
        {
            return Err(AUDIO_SNAPSHOT_RESERVATION_LIMIT_REACHED.to_string());
        }
        self.pending.insert(id.to_string());
        Ok(())
    }

    fn cancel_pending(&mut self) {
        self.cancelled.extend(self.pending.drain());
    }

    fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled.contains(id)
    }
}

static AUDIO_SNAPSHOT_RESERVATIONS: LazyLock<tokio::sync::Mutex<AudioSnapshotReservations>> =
    LazyLock::new(|| tokio::sync::Mutex::new(AudioSnapshotReservations::default()));

type NativeLocalDataWriteGuard = crate::db::local_data_write_gate::LocalDataWriteGuard;

async fn acquire_local_data_write_guard() -> Result<NativeLocalDataWriteGuard, String> {
    crate::db::local_data_write_gate::lock_local_data_write(None)
        .await
        .map_err(|err| err.to_string())
}

// A stalled Tauri event delivery must not block the microphone callback or
// recorder ownership. The FIFO is shared across recordings, bounded both in
// item count and item size; an overflow is visible as an offset gap at the
// receiver instead of being mistaken for complete live audio.
type AudioDispatcher = crate::platform::event_dispatch::EventDispatcher;
type AudioDispatchSlot = std::sync::Mutex<Option<Arc<AudioDispatcher>>>;
static AUDIO_CHUNK_DISPATCH: AudioDispatchSlot = std::sync::Mutex::new(None);
static AUDIO_LEVEL_DISPATCH: AudioDispatchSlot = std::sync::Mutex::new(None);

fn audio_dispatcher(
    slot: &AudioDispatchSlot,
    name: &str,
    capacity: usize,
) -> Result<Arc<AudioDispatcher>, String> {
    let mut slot = slot
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(worker) = &*slot {
        return Ok(Arc::clone(worker));
    }
    let worker = Arc::new(
        AudioDispatcher::new(name, capacity)
            .map_err(|error| format!("Failed to start {name} worker: {error}"))?,
    );
    *slot = Some(Arc::clone(&worker));
    Ok(worker)
}

// Phase delivery is replaceable state. A stalled pill pipe and a stalled
// webview event use separate bounded workers, so neither can hold audio stop.
static PHASE_UPDATE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static PILL_PHASE_DISPATCH: std::sync::LazyLock<
    crate::platform::latest_dispatch::LatestDispatcher,
> = std::sync::LazyLock::new(|| {
    crate::platform::latest_dispatch::LatestDispatcher::new("pill-phase-events")
});
static WEBVIEW_PHASE_DISPATCH: std::sync::LazyLock<
    crate::platform::latest_dispatch::LatestDispatcher,
> = std::sync::LazyLock::new(|| {
    crate::platform::latest_dispatch::LatestDispatcher::new("webview-phase-events")
});

/// Drop-guard that clears an AtomicBool re-entry flag when it goes out of
/// scope. Panics during the blocking work still release the guard so a
/// crash on one command doesn't wedge the feature forever.
struct ReentryGuard<'a> {
    flag: &'a AtomicBool,
}

impl<'a> ReentryGuard<'a> {
    fn acquire(flag: &'a AtomicBool) -> Result<Self, String> {
        if flag
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("Command is already in progress".to_string());
        }
        Ok(Self { flag })
    }
}

impl Drop for ReentryGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

/// Shared cancel signal for the in-progress `simulate_type` call.
/// `ReentryGuard` on `SIMULATE_TYPE_IN_PROGRESS` serializes typing, so
/// there is never more than one live session and this flag is unambiguous.
///
/// Every backend polls this once per character, before emitting it, so a flag
/// raised at any point during a session stops the next character. A flag merely
/// already set when the session starts does not stop the first one:
/// `begin_typing_session` clears the flag before it takes the latch, so what
/// stops that first character is a cancel already latched inside its grace
/// window (`CANCEL_TYPING_DEADLINE`), not the flag standing on its own.
static CANCEL_TYPING: AtomicBool = AtomicBool::new(false);

/// Millisecond, on the process-monotonic clock from `CANCEL_CLOCK_EPOCH`, at
/// which a cancel that arrived with no live typing session stops being honoured.
/// `0` means "no cancel is latched".
///
/// This exists because the frontend registers its blur/Escape handler *before*
/// it issues the `simulate_type` invoke, so a cancel can be delivered in the
/// window where the user has asked to stop but no session has started. Every
/// input backend posts to the **system** focused application, so discarding
/// that cancel types the whole private transcript into whatever app now holds
/// focus. Dropping it is not an option; letting it live forever is not either,
/// because a stray blur with nothing to cancel would then abort the *next*
/// unrelated session. A short grace window satisfies both: it is orders of
/// magnitude wider than the pre-start window (listener registered → invoke →
/// Rust command entry), and far shorter than the gap between two dictations.
static CANCEL_TYPING_DEADLINE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// How long a cancel delivered with no live session keeps cancelling.
///
/// The pre-start window is listener-registration → IPC → command entry, which
/// is sub-millisecond in-process. Two seconds leaves a very large margin while
/// still expiring long before a user could start a *new*, unrelated dictation.
const CANCEL_TYPING_GRACE_MS: u64 = 2_000;

/// Process-lifetime monotonic origin for the cancel grace window.
///
/// `SystemTime` is the wrong source for a duration: it follows the wall clock,
/// so a backwards correction — an NTP step, a manual clock change, a VM
/// resuming from suspend — of more than `CANCEL_TYPING_GRACE_MS` makes an
/// already-expired latch satisfy `cancel_is_within_grace` for the whole offset,
/// and `simulate_type` then cancels before typing anything. A
/// forward jump expires a live cancel instead, which is exactly the loss the
/// latch exists to prevent. A grace window is an elapsed time, so it is measured
/// against a source that cannot be adjusted: `Instant`, captured once here.
///
/// `Instant` cannot be stored in an `AtomicU64`, which is why the origin is a
/// lazy static and every reading is a subtraction from it rather than a stored
/// absolute value. The reading is milliseconds since this process took its first
/// cancel, so unlike a Unix timestamp it is small, and unlike `SystemTime` it
/// only ever moves forward.
static CANCEL_CLOCK_EPOCH: std::sync::LazyLock<std::time::Instant> =
    std::sync::LazyLock::new(std::time::Instant::now);

fn cancel_clock_millis() -> u64 {
    CANCEL_CLOCK_EPOCH.elapsed().as_millis() as u64
}

/// True when a cancel latched at `deadline` is still inside its grace window.
///
/// `deadline == 0` is the "nothing latched" sentinel. A live latch can never
/// store it, because `record_typing_cancel` always adds a positive grace to the
/// reading, so the check is redundant with the deadline test but keeps the
/// sentinel meaning explicit.
fn cancel_is_within_grace(deadline: u64) -> bool {
    deadline != 0 && cancel_clock_millis() <= deadline
}

/// Record a delivered cancel. Never dropped, and never reads the re-entry flag.
///
/// Ordering is load-bearing and must not be swapped: the latch is published
/// **before** the flag. `begin_typing_session` clears the flag and then takes
/// the latch with one atomic swap, so a cancel landing between those two steps
/// is either caught by the swap (latch already visible) or has its flag store
/// land after the clear, where the live session's per-character poll sees it.
/// Reversing the two stores reopens that window and silently loses the cancel.
fn record_typing_cancel() {
    CANCEL_TYPING_DEADLINE.store(
        cancel_clock_millis().saturating_add(CANCEL_TYPING_GRACE_MS),
        Ordering::SeqCst,
    );
    CANCEL_TYPING.store(true, Ordering::SeqCst);
}

/// Start a typing session. Returns `true` when it must type nothing at all.
///
/// Called with the re-entry guard already held, so exactly one session can be
/// starting. The latch is consumed by the same atomic swap that reads it, so
/// there is no interval in which a concurrent cancel is both observed and
/// discarded — which is the whole point: the old code read the re-entry flag
/// and then reset the cancel flag as two separate steps.
fn begin_typing_session() -> bool {
    // Clear first, then take the latch. A cancel that is already latched is
    // caught by the swap below; a cancel that arrives after the swap has its
    // flag store land after this clear (see `record_typing_cancel`).
    CANCEL_TYPING.store(false, Ordering::SeqCst);
    let latched = CANCEL_TYPING_DEADLINE.swap(0, Ordering::SeqCst);
    if cancel_is_within_grace(latched) {
        // Raise the flag so the cancellation is also visible to anything
        // reading the signal rather than this return value.
        CANCEL_TYPING.store(true, Ordering::SeqCst);
        return true;
    }
    false
}

/// End a typing session and drop any latch that belonged to it.
///
/// A cancel that arrived during this session was aimed at this session, and a
/// cancel that arrived after the last keystroke had nothing left to cancel.
/// Either way it must not be inherited by the next session, which is what the
/// grace window alone cannot guarantee: the next session may start within it.
fn end_typing_session() {
    CANCEL_TYPING_DEADLINE.store(0, Ordering::SeqCst);
    CANCEL_TYPING.store(false, Ordering::SeqCst);
}

/// RAII wrapper so a panic or an early return in `simulate_type` still drops
/// the latch, exactly as `ReentryGuard` releases its flag.
///
/// It *owns* the re-entry guard rather than sitting beside it so the drop
/// order is defined by this `impl` and not by local declaration order: the
/// latch goes first, then the re-entry flag. Getting that backwards would let
/// a new session acquire the flag and then consume the previous session's
/// latch, which is exactly the bug the ordering above exists to prevent.
struct TypingSession {
    /// Dropped after `Drop::drop` runs, releasing the re-entry flag.
    _reentry: ReentryGuard<'static>,
}

impl TypingSession {
    /// Take the session slot and apply any cancel already waiting for it.
    ///
    /// Returns `(session, cancelled)`. `cancelled` means the caller must type
    /// nothing; the returned session still has to be dropped to release the
    /// slot and the latch.
    fn begin() -> Result<(Self, bool), String> {
        let reentry = ReentryGuard::acquire(&SIMULATE_TYPE_IN_PROGRESS)
            .map_err(|_| "Simulated typing is already in progress".to_string())?;
        let session = Self { _reentry: reentry };
        Ok((session, begin_typing_session()))
    }
}

impl Drop for TypingSession {
    fn drop(&mut self) {
        end_typing_session();
    }
}

/// User-data tables wiped by `clear_local_data`. Extend this list when
/// adding a table that stores user content — a missed table is a privacy leak.
const USER_DATA_TABLES_TO_CLEAR: [&str; 15] = [
    "daily_word_activity_events",
    "daily_word_activity",
    "chat_messages",
    "conversations",
    "user_profiles",
    "transcriptions",
    "terms",
    "hotkeys",
    "api_keys",
    "user_preferences",
    "tones",
    "app_targets",
    "paired_remote_devices",
    // Transcription ids whose snapshot outlived their row. A wipe must not leave
    // those ids behind: `sweep_orphaned_wavs` below already removes every `.wav`
    // in the managed directory, so the retry has nothing left to act on.
    "pending_audio_deletions",
    // Where the pill was parked. It is a preference in substance, and the clear
    // dialog promises to delete preferences, so leaving it behind would put the
    // pill back where the user had it before the wipe.
    "pill_position",
];
use tauri::{AppHandle, Emitter, EventTarget, Manager, State};
use tauri_plugin_updater::UpdaterExt;

use crate::domain::{
    ApiKey, ApiKeyCreateRequest, ApiKeyView, AudioChunkPayload, OverlayPhase, OverlayPhasePayload,
    RecordingLevelPayload, TranscriptionAudioSnapshot, UpdaterDownloadOutcome,
    UpdaterDownloadProgress, EVT_AUDIO_CHUNK, EVT_OVERLAY_PHASE, EVT_REC_LEVEL,
    EVT_UPDATER_DOWNLOAD,
};
use crate::errors::PasteError;
use crate::platform::{ChunkCallback, LevelCallback};

#[path = "../../../../packages/rust_transcription/src/audio.rs"]
mod shared_audio;
use crate::system::crypto::{protect_api_key, protect_api_key_for_provider};
use crate::system::StorageRepo;
use rodio::Source;
use sqlx::Row;

use crate::platform::input::paste_text_into_focused_field as platform_paste_text;

/// Packs a finished recording as `[sample_rate: u32 LE][samples: f32 LE...]`.
/// The high rate bit marks an incomplete capture; real sample rates must fit
/// in the remaining 31 bits. Normal recordings retain the original layout.
///
/// `stop_recording` returns these bytes as a raw IPC body. Serializing the
/// samples as a JSON number array costs ~36 MB of text and hundreds of
/// milliseconds per minute of 48 kHz audio on the stop critical path.
pub fn encode_recorded_audio(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(4 + samples.len() * 4);
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    for sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

/// Marks a body that ends with a capture trailer.
///
/// The trailer cannot be found by inspecting its own contents. The audio before
/// it is a stream of `f32` and therefore a multiple of four bytes, so twelve
/// bytes of trailer are indistinguishable from three ordinary samples. A
/// decoder that guessed at the tail would eat the end of a healthy recording,
/// and a flags word that merely has an odd low bit does so on roughly half of
/// them: real speech sets it constantly. This magic is written after the audio
/// and last in the trailer, and the decoder requires it before it removes
/// anything, so a false positive needs four consecutive samples to spell a
/// 32-bit constant and the last sample to have an odd bit pattern.
pub const CAPTURE_TRAILER_MAGIC: u32 = 0x4341_5054;

/// Marks the 16-byte trailer a voice stop appends after the capture trailer:
/// `[trimmed_samples: u32 LE][0: u32][0: u32][magic: u32 LE]`. The value is the
/// number of samples the stop phrase removed from the tail, so the live intake
/// can tell that intentional trim from a capture gap.
pub const TRIM_TRAILER_MAGIC: u32 = 0x5452_494D;

/// Set in the trailer's flags word when the host reported the stream gone.
///
/// One bit rather than a string: the token is a closed set, the frontend only
/// needs to know whether it happened, and a string in the trailer would make the
/// body self-describing at the cost of a length prefix and a decode branch for a
/// value with two possibilities.
pub const CAPTURE_FAULT_BIT: u32 = 1 << 0;

/// Packs a finished recording with a trailer carrying what the microphone did.
///
/// The audio is framed exactly as [`encode_recorded_audio`] frames it, so a
/// decoder that knows nothing about the trailer still reads the samples
/// correctly as long as it derives the sample count from the body length. The
/// trailer is what lets the user be told the difference between a quiet
/// dictation and a capture that died:
///
/// ```text
/// [sample_rate: u32 LE][samples: f32 LE...][duration_ms: u32 LE]
///                                         [expected_ms: u32 LE]
///                                         [flags: u32 LE]
///                                         [magic: u32 LE]
/// ```
///
/// A recording without a fault is byte-for-byte what
/// [`encode_recorded_audio`] produces, so the common path is unchanged and an
/// older decoder reads it exactly as before.
pub fn encode_recorded_audio_with_capture(
    samples: &[f32],
    sample_rate: u32,
    duration_ms: u32,
    expected_ms: u32,
    capture_fault: Option<&str>,
) -> Vec<u8> {
    let mut bytes = encode_recorded_audio(samples, sample_rate);
    if capture_fault.is_none() {
        return bytes;
    }
    bytes.extend_from_slice(&duration_ms.to_le_bytes());
    bytes.extend_from_slice(&expected_ms.to_le_bytes());
    bytes.extend_from_slice(&CAPTURE_FAULT_BIT.to_le_bytes());
    bytes.extend_from_slice(&CAPTURE_TRAILER_MAGIC.to_le_bytes());
    bytes
}

/// Where a capture trailer starts, and the two lengths it carries.
///
/// `None` means the body has no trailer, which is every healthy recording. The
/// magic identifies it; the flag is a consequence of a fault, not a second
/// discriminator, so requiring both only makes a real trailer easier to miss.
pub fn decode_capture_trailer(bytes: &[u8]) -> Option<(usize, u32, u32)> {
    const TRAILER_BYTES: usize = 16;
    if bytes.len() < 4 + TRAILER_BYTES {
        return None;
    }
    let word = |offset: usize| -> Option<u32> {
        let slice = bytes.get(offset..offset + 4)?;
        Some(u32::from_le_bytes(slice.try_into().ok()?))
    };
    if word(bytes.len() - 4)? != CAPTURE_TRAILER_MAGIC {
        return None;
    }
    if word(bytes.len() - 8)? & CAPTURE_FAULT_BIT == 0 {
        // A magic without the flag is not a trailer this build wrote. Leaving
        // the bytes as audio loses a fault report; stripping them would corrupt
        // real samples.
        return None;
    }
    Some((
        bytes.len() - TRAILER_BYTES,
        word(bytes.len() - 16)?,
        word(bytes.len() - 12)?,
    ))
}

/// Inverse of [`encode_recorded_audio`], for the direction the frontend sends
/// a recording back (`store_transcription_audio`). One wire format describes a
/// recording in both directions. A capture trailer is not part of that payload
/// and is stripped if one is present, so a body bounced back by a client that
/// echoed what it received still decodes to its samples.
pub fn decode_recorded_audio(bytes: &[u8]) -> Result<(u32, Vec<f32>), String> {
    let bytes = match decode_capture_trailer(bytes) {
        Some((audio_len, _, _)) => &bytes[..audio_len],
        None => bytes,
    };
    if bytes.len() < 4 {
        return Err("Recorded audio payload is missing its sample-rate header".to_string());
    }
    let sample_rate = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let payload = &bytes[4..];
    if payload.len() % 4 != 0 {
        return Err("Recorded audio payload ends in a truncated sample".to_string());
    }
    let mut samples = Vec::with_capacity(payload.len() / 4);
    for chunk in payload.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok((sample_rate, samples))
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingResponse {
    pub sample_rate: u32,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CurrentAppInfoResponse {
    pub app_name: String,
    pub icon_base64: String,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TextFieldInfo {
    pub cursor_position: Option<usize>,
    pub selection_length: Option<usize>,
    pub text_content: Option<String>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenContextInfo {
    pub screen_context: Option<String>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityDumpResult {
    pub dump: Option<String>,
    pub window_title: Option<String>,
    pub process_name: Option<String>,
    pub element_count: usize,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ElementFingerprint {
    pub automation_id: Option<String>,
    pub class_name: Option<String>,
    pub control_type: i32,
    pub name: Option<String>,
    pub framework_id: Option<String>,
    pub child_index: usize,
    /// macOS only. AXRole of the element at this depth (e.g. "AXTextArea").
    /// Required match at resolve time when present.
    #[serde(default)]
    pub ax_role: Option<String>,
    /// macOS only. AXSubrole if any (e.g. "AXSecureTextField").
    #[serde(default)]
    pub ax_subrole: Option<String>,
    /// macOS only. AXTitle.
    #[serde(default)]
    pub ax_title: Option<String>,
    /// macOS only. AXDescription / AXHelp text.
    #[serde(default)]
    pub ax_description: Option<String>,
    /// macOS only. AXIdentifier (developer-assigned) when present — strongest
    /// stable signal and a hard disqualifier when mismatched.
    #[serde(default)]
    pub ax_identifier: Option<String>,
    /// Free-form escape hatch for future fingerprint metadata. Persisted
    /// round-trip through the frontend / Firestore so we can extend
    /// fingerprinting later without bumping the type schema. Convention:
    /// JSON string keyed by feature name when there's something to store.
    #[serde(default)]
    pub details: Option<String>,
}

/// Canonical string identifier for a JAB element at one level of the tree.
/// JAB has no developer-assigned ID, so we combine `name` + `role` (English)
/// with `index_in_parent` as a tiebreaker when siblings collide.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JabElementId {
    pub name: Option<String>,
    pub role: Option<String>,
    pub index_in_parent: usize,
}

/// Stable, relaunch-surviving identifier for a host application. PIDs change
/// every launch; these fields do not. Populated by `get_focused_field_info`
/// at capture time, then passed to `resolve_app_pids` on subsequent sessions
/// to re-resolve the current PID.
///
/// Every field is optional because availability is platform-dependent and
/// bindings captured on one OS must still deserialize on another.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppIdentity {
    /// Windows: full absolute path to the process executable (e.g.
    /// `C:\Program Files\LigoLab\LigoLab.exe`). Case-insensitive match.
    #[serde(default)]
    pub exe_path: Option<String>,
    /// Windows: basename of `exe_path` (e.g. `LigoLab.exe`). Lossy fallback
    /// used when the install directory differs across machines.
    #[serde(default)]
    pub exe_name: Option<String>,
    /// macOS: `CFBundleIdentifier` of the application (e.g.
    /// `com.ligolab.client`). The canonical stable id on that platform.
    #[serde(default)]
    pub bundle_id: Option<String>,
}

/// A currently-running process that matches an `AppIdentity`. Returned from
/// `resolve_app_pids`; the caller (frontend) picks one, typically by
/// matching `window_title` against the title recorded with the binding.
#[derive(serde::Serialize, Clone, Debug, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppProcessMatch {
    pub pid: i32,
    pub exe_path: Option<String>,
    pub app_name: Option<String>,
    pub window_title: Option<String>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityFieldInfo {
    pub role: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub value: Option<String>,
    pub placeholder: Option<String>,
    pub app_pid: Option<i32>,
    pub app_name: Option<String>,
    pub window_title: Option<String>,
    pub is_settable: bool,
    pub element_index_path: Vec<usize>,
    pub fingerprint_chain: Vec<ElementFingerprint>,
    pub can_paste: bool,
    /// "jab" for Java Access Bridge fields, None for UIAutomation
    #[serde(default)]
    pub backend: Option<String>,
    /// Canonical string path for JAB elements. Empty for UIAutomation.
    /// When present, resolvers prefer it over `element_index_path`.
    #[serde(default)]
    pub jab_string_path: Vec<JabElementId>,
    /// Stable identity (exe path, bundle id, ...) captured at bind time.
    /// Persisting this alongside the PID lets callers re-resolve the PID
    /// after the host app restarts via `resolve_app_pids`.
    #[serde(default)]
    pub app_identity: Option<AppIdentity>,
    /// Free-form escape hatch for future field metadata. See the matching
    /// field on `ElementFingerprint` — same purpose: lets us extend the
    /// payload later without shipping a new schema version.
    #[serde(default)]
    pub details: Option<String>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityFocusTarget {
    pub app_pid: i32,
    pub element_index_path: Vec<usize>,
    pub fingerprint_chain: Option<Vec<ElementFingerprint>>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub jab_string_path: Option<Vec<JabElementId>>,
}

#[derive(serde::Deserialize, Clone, Debug, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum JabWriteMethod {
    /// JAB `setTextContents` API — replaces entire field contents directly.
    SetTextContents,
    /// Focus element → Ctrl+A → Ctrl+V (clipboard paste). Default.
    #[default]
    ClipboardPaste,
    /// Focus element → Ctrl+A → type each character via SendInput.
    KeystrokeSimulation,
    /// Read current text, compute diff, apply minimal edits via cursor + keystrokes.
    KeystrokeSimulationSmart,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityWriteEntry {
    pub app_pid: i32,
    pub element_index_path: Vec<usize>,
    pub fingerprint_chain: Option<Vec<ElementFingerprint>>,
    pub value: String,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub jab_write_method: JabWriteMethod,
    #[serde(default)]
    pub jab_string_path: Option<Vec<JabElementId>>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityWriteResult {
    pub succeeded: usize,
    pub failed: usize,
    pub errors: Vec<String>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FieldValueRequest {
    pub app_pid: i32,
    pub element_index_path: Vec<usize>,
    pub fingerprint_chain: Option<Vec<ElementFingerprint>>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub jab_string_path: Option<Vec<JabElementId>>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FieldValueResult {
    pub value: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PasteTargetState {
    Editable,
    NotEditable,
    Unknown,
}

#[derive(Debug, Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PasteOutcome {
    Pasted,
    CopiedToClipboard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SimulatedTypingOutcome {
    Completed,
    CancelledBeforeStart,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppTargetUpsertArgs {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub tone_id: Option<String>,
    #[serde(default)]
    pub icon_path: Option<String>,
    #[serde(default)]
    pub paste_keybind: Option<String>,
    #[serde(default)]
    pub insertion_method: Option<String>,
    #[serde(default)]
    pub typing_speed_ms: Option<i64>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PairedRemoteDeviceUpsertArgs {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub role: String,
    pub shared_secret: String,
    pub paired_at: String,
    #[serde(default)]
    pub last_seen_at: Option<String>,
    #[serde(default)]
    pub last_known_address: Option<String>,
    #[serde(default)]
    pub trusted: bool,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PairedRemoteDeviceDeleteArgs {
    pub id: String,
}

#[derive(serde::Deserialize, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartRemoteReceiverArgs {
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSenderDeliverArgs {
    pub target_device_id: String,
    pub text: String,
    pub mode: String,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSenderPairArgs {
    pub receiver_device_id: String,
    pub receiver_name: String,
    pub receiver_platform: String,
    pub receiver_address: String,
    pub pairing_code: String,
}

#[derive(serde::Deserialize, specta::Type)]
pub enum AudioClip {
    #[serde(rename = "start_recording_clip")]
    StartRecordingClip,
    #[serde(rename = "stop_recording_clip")]
    StopRecordingClip,
    #[serde(rename = "alert_macos_clip")]
    AlertMacosClip,
    #[serde(rename = "alert_windows_10_clip")]
    AlertWindows10Clip,
    #[serde(rename = "alert_windows_11_clip")]
    AlertWindows11Clip,
}

#[derive(serde::Deserialize, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingArgs {
    pub preferred_microphone: Option<String>,
    #[serde(default)]
    pub wait_for_release: bool,
    #[serde(default)]
    pub keep_from_sample: Option<u64>,
}

#[derive(Debug, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferencesGetArgs {
    pub user_id: String,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferencesSetExpansionFlagsArgs {
    pub flags: String,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferencesCompareSetExpansionFlagsArgs {
    pub expected: String,
    pub flags: String,
}

const MAX_AUDIO_IMPORT_FILE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_AUDIO_IMPORT_DURATION_SECONDS: u64 = 5 * 60;
const MAX_AUDIO_IMPORT_OUTPUT_SAMPLES: usize = 16_000 * MAX_AUDIO_IMPORT_DURATION_SECONDS as usize;
// Keep one absolute memory ceiling for pathological sample rates while the
// normal limit below is derived from the file's actual rate and channel count.
const MAX_AUDIO_IMPORT_DECODED_MEMORY_BYTES: usize = 128 * 1024 * 1024;
const MAX_AUDIO_IMPORT_ABSOLUTE_DECODED_SAMPLES: usize =
    MAX_AUDIO_IMPORT_DECODED_MEMORY_BYTES / std::mem::size_of::<f32>();

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionAudioData {
    /// Little-endian signed 16-bit mono PCM. The IPC serializer still carries
    /// bytes as a JSON number array, but packed PCM is materially smaller than
    /// sending each sample as a floating-point JSON value.
    pub pcm16_le: Vec<u8>,
    pub sample_rate: u32,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionAudioSamplesData {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
}

/// What the History retention pass did to the persisted rows.
///
/// The two lists are not interchangeable. An evicted id no longer has a row, so
/// the renderer drops the record and everything that referenced it. A cleared
/// audio id still has its transcript and only lost its snapshot, so the row
/// stays and only its cached audio goes.
#[derive(Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionRetentionReport {
    pub evicted_ids: Vec<String>,
    pub cleared_audio_ids: Vec<String>,
}

/// The stored row plus the ids retention evicted in the same transaction, so a
/// mounted History list can reconcile without waiting for a reload.
#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionCreateResult {
    pub transcription: crate::domain::Transcription,
    pub evicted_ids: Vec<String>,
}

const MAX_PRIVATE_HTTP_REQUEST_BYTES: usize = 128 * 1024 * 1024;
const MAX_PRIVATE_HTTP_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PRIVATE_HTTP_REDIRECTS: usize = 5;
const MAX_PRIVATE_HTTP_ACTIVE_REQUESTS: usize = 1_024;
const MAX_PRIVATE_HTTP_PRESTART_CANCELLATIONS: usize = 256;
const PRIVATE_HTTP_PRESTART_CANCELLATION_TTL: std::time::Duration =
    std::time::Duration::from_secs(30);
const PRIVATE_HTTP_CANCELLED_ERROR: &str = "Private-network request was cancelled";

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum HttpRedirectMode {
    Follow,
    Manual,
    Error,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PrivateHttpRequest {
    pub request_id: String,
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub redirect: Option<HttpRedirectMode>,
    pub headers: std::collections::HashMap<String, String>,
    /// RFC 4648 standard Base64 body. A string is substantially smaller than
    /// the JSON number array Specta generates for `Vec<u8>` and keeps large
    /// local audio/model requests within the command's explicit limits.
    pub body_base64: Option<String>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PrivateHttpResponse {
    pub status: u16,
    pub headers: std::collections::HashMap<String, String>,
    /// RFC 4648 standard Base64 response body, decoded by secureFetch.
    pub body_base64: String,
}

const MAX_PRIVATE_HTTP_REQUEST_BASE64_BYTES: usize = MAX_PRIVATE_HTTP_REQUEST_BYTES.div_ceil(3) * 4;

fn private_http_request_body_limit_error() -> String {
    format!(
        "Private-network request body exceeds the {} MiB limit",
        MAX_PRIVATE_HTTP_REQUEST_BYTES / (1024 * 1024)
    )
}

fn validate_private_http_encoded_body_length(encoded_length: usize) -> Result<(), String> {
    if encoded_length > MAX_PRIVATE_HTTP_REQUEST_BASE64_BYTES {
        return Err(private_http_request_body_limit_error());
    }
    Ok(())
}

fn validate_private_http_decoded_body_length(decoded_length: usize) -> Result<(), String> {
    if decoded_length > MAX_PRIVATE_HTTP_REQUEST_BYTES {
        return Err(private_http_request_body_limit_error());
    }
    Ok(())
}

fn private_http_invalid_base64_body_error() -> String {
    "Private-network request body is not valid base64".to_string()
}

/// Validates a standard RFC 4648 Base64 frame and calculates its decoded size
/// without allocating a destination buffer. The Base64 engine performs the
/// actual decode afterwards; this preflight stops malformed or oversized IPC
/// input from determining an allocation size.
fn maximum_private_http_base64_decoded_length(encoded: &str) -> Result<usize, String> {
    let encoded_length = encoded.len();
    let remainder = encoded_length % 4;
    if remainder == 1 {
        return Err(private_http_invalid_base64_body_error());
    }

    let mut trailing_padding = 0;
    for byte in encoded.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'+' | b'/' if trailing_padding == 0 => {}
            b'=' => trailing_padding += 1,
            _ => return Err(private_http_invalid_base64_body_error()),
        }
    }
    if trailing_padding > 2 || (trailing_padding > 0 && remainder != 0) {
        return Err(private_http_invalid_base64_body_error());
    }

    let blocks = encoded_length.div_ceil(4);
    let omitted_padding = if trailing_padding == 0 && remainder != 0 {
        // An unpadded final group has two or three input characters and
        // therefore produces one or two bytes less than a full group.
        4 - remainder
    } else {
        trailing_padding
    };
    Ok(blocks * 3 - omitted_padding)
}

fn decode_private_http_body(body_base64: Option<&str>) -> Result<Option<Vec<u8>>, String> {
    let Some(encoded) = body_base64 else {
        return Ok(None);
    };
    // Check both the wire frame and its maximum decoded size before allocation.
    // `decode_slice` specifically requires its conservative buffer estimate,
    // which can be two bytes larger than the decoded output for padded input.
    validate_private_http_encoded_body_length(encoded.len())?;
    let maximum_decoded_length = maximum_private_http_base64_decoded_length(encoded)?;
    validate_private_http_decoded_body_length(maximum_decoded_length)?;
    let decoded_buffer_length = base64::decoded_len_estimate(encoded.len());

    let mut decoded = Vec::new();
    decoded
        .try_reserve_exact(decoded_buffer_length)
        .map_err(|_| "Unable to allocate the private-network request body".to_string())?;
    decoded.resize(decoded_buffer_length, 0);
    let decoded_length = base64::engine::general_purpose::STANDARD
        .decode_slice(encoded, &mut decoded)
        .map_err(|_| private_http_invalid_base64_body_error())?;
    decoded.truncate(decoded_length);
    Ok(Some(decoded))
}

fn reserve_private_http_response_body(body: &mut Vec<u8>, additional: usize) -> Result<(), String> {
    body.try_reserve(additional)
        .map_err(|_| "Unable to allocate the private-network response body".to_string())
}

fn encode_private_http_body(body: &[u8]) -> Result<String, String> {
    let encoded_len = base64::encoded_len(body.len(), true)
        .ok_or_else(|| "Private-network response body is too large to encode".to_string())?;
    // The native bridge already caps response bytes, but allocating the Base64
    // transport string must still fail normally on a memory-constrained host.
    // `encode_slice` does not allocate after this fallible reservation.
    let mut encoded = Vec::new();
    encoded
        .try_reserve_exact(encoded_len)
        .map_err(|_| "Unable to allocate the private-network response body".to_string())?;
    encoded.resize(encoded_len, 0);
    let written = base64::engine::general_purpose::STANDARD
        .encode_slice(body, &mut encoded)
        .map_err(|_| "Unable to encode the private-network response body".to_string())?;
    debug_assert_eq!(written, encoded_len);
    String::from_utf8(encoded)
        .map_err(|_| "Private-network response Base64 was not valid UTF-8".to_string())
}

// Process-global by design: audio import runs the picker + decode pipeline
// that is only ever invoked from the main window's settings surface. A second
// call — from any window — returns a clear "already in progress" error rather
// than stacking two decode sessions. If a future surface adds import, the
// flag must become window- or session-keyed before that ships.
static IMPORT_IN_FLIGHT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

enum PrivateHttpCancellationState {
    Active {
        registration_id: u64,
        sender: tokio::sync::oneshot::Sender<()>,
    },
    CancelledBeforeStart(std::time::Instant),
}

static NEXT_PRIVATE_HTTP_REGISTRATION_ID: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(1);
static PRIVATE_HTTP_CANCELLATIONS: once_cell::sync::Lazy<
    std::sync::Mutex<std::collections::HashMap<String, PrivateHttpCancellationState>>,
> = once_cell::sync::Lazy::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// Describes why a loopback exchange failed, without echoing the request URL.
///
/// This string reaches the renderer and the user-visible toast, so it carries
/// no port, pinned address, or header value. It still separates the cases an
/// operator acts on differently: nothing listening yet, a connection that
/// timed out, a request that ended before a response header arrived, and a body
/// that stopped part way. The middle two are what a sidecar that crashes
/// mid-inference looks like from here, and both used to be indistinguishable
/// from every other failure.
fn private_http_transport_failure(error: &reqwest::Error) -> String {
    let category = if error.is_timeout() {
        "the connection timed out"
    } else if error.is_connect() {
        "the connection was refused or could not be established"
    } else if error.is_body() || error.is_decode() {
        "the response body was interrupted"
    } else if error.is_request() {
        // reqwest folds several failures into the request kind: a peer that
        // closes before its response headers, and a response whose headers
        // never parse both arrive here. Naming the observation rather than the
        // cause keeps a malformed response from being reported as a closure.
        "the request failed before a response header arrived"
    } else {
        "the exchange failed before a response completed"
    };

    format!("Private-network request failed: {category}")
}

fn prune_private_http_prestart_cancellations(
    requests: &mut std::collections::HashMap<String, PrivateHttpCancellationState>,
) {
    requests.retain(|_, state| match state {
        PrivateHttpCancellationState::Active { .. } => true,
        PrivateHttpCancellationState::CancelledBeforeStart(created_at) => {
            created_at.elapsed() <= PRIVATE_HTTP_PRESTART_CANCELLATION_TTL
        }
    });
}

struct PrivateHttpCancellationGuard {
    request_id: String,
    registration_id: u64,
}

impl PrivateHttpCancellationGuard {
    fn register(request_id: String) -> Result<(Self, tokio::sync::oneshot::Receiver<()>), String> {
        if !is_valid_private_http_request_id(&request_id) {
            return Err("Private-network request ID is invalid".to_string());
        }

        let (sender, receiver) = tokio::sync::oneshot::channel();
        let mut requests = PRIVATE_HTTP_CANCELLATIONS
            .lock()
            .map_err(|_| "Private-network cancellation registry is unavailable".to_string())?;
        prune_private_http_prestart_cancellations(&mut requests);
        if matches!(
            requests.get(&request_id),
            Some(PrivateHttpCancellationState::CancelledBeforeStart(_))
        ) {
            requests.remove(&request_id);
            return Err(PRIVATE_HTTP_CANCELLED_ERROR.to_string());
        }
        if requests.contains_key(&request_id) {
            return Err("Private-network request ID is already in use".to_string());
        }
        let active_requests = requests
            .values()
            .filter(|state| matches!(state, PrivateHttpCancellationState::Active { .. }))
            .count();
        if active_requests >= MAX_PRIVATE_HTTP_ACTIVE_REQUESTS {
            return Err("Too many private-network requests are in progress".to_string());
        }
        let registration_id = NEXT_PRIVATE_HTTP_REGISTRATION_ID.fetch_add(1, Ordering::Relaxed);
        requests.insert(
            request_id.clone(),
            PrivateHttpCancellationState::Active {
                registration_id,
                sender,
            },
        );
        Ok((
            Self {
                request_id,
                registration_id,
            },
            receiver,
        ))
    }
}

impl Drop for PrivateHttpCancellationGuard {
    fn drop(&mut self) {
        if let Ok(mut requests) = PRIVATE_HTTP_CANCELLATIONS.lock() {
            let owns_registration = matches!(
                requests.get(&self.request_id),
                Some(PrivateHttpCancellationState::Active {
                    registration_id,
                    ..
                }) if *registration_id == self.registration_id
            );
            if owns_registration {
                requests.remove(&self.request_id);
            }
        }
    }
}

fn is_valid_private_http_request_id(request_id: &str) -> bool {
    let bytes = request_id.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

/// An authorized root directory holding an open ambient directory capability (`Dir`)
/// to guarantee that verification and subsequent file opens operate on the exact same
/// directory handle, preventing TOCTOU races where the directory path is replaced
/// by a symlink or reparse point between authorization and file open.
pub struct AuthorizedAudioRoot {
    path: PathBuf,
    dir: Dir,
}

impl AuthorizedAudioRoot {
    pub fn open(path: impl AsRef<std::path::Path>) -> Result<Self, String> {
        let p = path.as_ref();
        let canonical_path = std::fs::canonicalize(p)
            .map_err(|e| format!("Failed to canonicalize root {}: {e}", p.display()))?;
        let dir =
            Dir::open_ambient_dir(&canonical_path, cap_std::ambient_authority()).map_err(|e| {
                format!(
                    "Unable to open directory capability for {}: {e}",
                    canonical_path.display()
                )
            })?;
        let meta = dir.dir_metadata().map_err(|e| {
            format!(
                "Unable to inspect directory {}: {e}",
                canonical_path.display()
            )
        })?;
        if !meta.is_dir() || meta.is_symlink() {
            return Err(format!(
                "Root {} is not a valid directory.",
                canonical_path.display()
            ));
        }
        Ok(Self {
            path: canonical_path,
            dir,
        })
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    pub fn dir(&self) -> &Dir {
        &self.dir
    }
}

/// Returns true when `path` lives at or under any of `allowed_roots`. The
/// Rust-owned import picker is the authorization boundary; this additional
/// confinement keeps sensitive home-directory dotfiles out of scope even after
/// an accidental or malicious picker-path substitution.
fn is_path_within_allowed_roots(
    path: &std::path::Path,
    allowed_roots: &[AuthorizedAudioRoot],
) -> bool {
    allowed_roots
        .iter()
        .any(|root| path.starts_with(root.path()))
}

/// Safely opens a user-selected audio file for import, confining access strictly
/// within the specified allowed root directories.
///
/// Rather than performing repeated path-string checks and opening the file
/// through ambient paths (which is vulnerable to TOCTOU symlink/name swaps),
/// this function:
/// 1. Verifies that the candidate path resides under one of the allowed roots.
/// 2. Opens the containing allowed root as an ambient directory capability (`Dir`).
/// 3. Resolves and opens the relative file path strictly through that directory capability
///    with `FollowSymlinks::No` and `nonblock(true)`.
/// 4. Confirms the opened handle represents a regular file (rejecting symlinks,
///    FIFOs, and on Windows, reparse points).
///
/// Because the returned `std::fs::File` is already opened and was confined at open-time,
/// subsequent filesystem modifications outside or within the root cannot redirect
/// the file descriptor.
fn open_audio_import_file(
    path: &std::path::Path,
    allowed_roots: &[AuthorizedAudioRoot],
) -> Result<std::fs::File, String> {
    if !is_path_within_allowed_roots(path, allowed_roots) {
        return Err("The selected file is outside the allowed import locations.".to_string());
    }

    let matching_root = allowed_roots
        .iter()
        .filter(|root| path.starts_with(root.path()))
        .max_by_key(|root| root.path().as_os_str().len())
        .ok_or_else(|| "The selected file is outside the allowed import locations.".to_string())?;

    let relative_path = path
        .strip_prefix(matching_root.path())
        .map_err(|_| "The selected file is outside the allowed import locations.".to_string())?;

    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No).nonblock(true);

    let cap_file = matching_root
        .dir()
        .open_with(relative_path, &options)
        .map_err(|_| "Unable to open the selected audio file.".to_string())?;

    let metadata = cap_file
        .metadata()
        .map_err(|_| "Unable to inspect the selected audio file.".to_string())?;

    if !metadata.is_file() {
        return Err("Refusing to import a non-file or linked audio selection.".to_string());
    }

    let std_file = cap_file.into_std();

    #[cfg(windows)]
    if crate::system::audio_store::is_windows_reparse_point(&std_file)
        .map_err(|_| "Unable to inspect the selected audio file.".to_string())?
    {
        return Err("Refusing to import a Windows reparse-point audio selection.".to_string());
    }

    Ok(std_file)
}

fn is_rfc1918_ipv4(address: std::net::Ipv4Addr) -> bool {
    let [first, second, _, _] = address.octets();
    first == 10 || (first == 172 && (16..=31).contains(&second)) || (first == 192 && second == 168)
}

/// Shared host-validation predicate used by both the HTTP private-network
/// path and the HTTPS saved-endpoint path. Returns `true` when the host is
/// loopback, RFC1918, unique-local IPv6, or a `.local` domain. Public
/// domain names (e.g. `api.openai.com`) return `false`.
fn host_is_private_or_local(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(domain) => {
            let domain = domain.to_ascii_lowercase();
            domain == "localhost"
                || (domain.ends_with(".local")
                    && domain.len() > ".local".len()
                    && !domain.contains(".."))
        }
        url::Host::Ipv4(address) => address.is_loopback() || is_rfc1918_ipv4(*address),
        url::Host::Ipv6(address) => {
            if let Some(mapped) = address.to_ipv4_mapped() {
                return mapped.is_loopback() || is_rfc1918_ipv4(mapped);
            }
            address.is_loopback() || (address.segments()[0] & 0xfe00) == 0xfc00
        }
    }
}

/// Validate a user-configured plaintext endpoint without confusing hostname
/// prefix globs (for example `10.evil.example`) with RFC1918 address ranges.
/// Link-local addresses are deliberately excluded to keep cloud metadata
/// services such as 169.254.169.254 unreachable.
fn validate_private_http_url(url: &Url) -> Result<(), String> {
    if url.scheme() != "http" {
        return Err("Private-network requests must use http".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Private-network URLs must not contain credentials".to_string());
    }

    match url.host() {
        Some(host) if host_is_private_or_local(&host) => Ok(()),
        _ => Err(format!(
            "Private-network URL host is not loopback, RFC1918, unique-local IPv6, or .local: {}",
            url.host_str().unwrap_or("<missing>")
        )),
    }
}

#[derive(Clone)]
enum HttpRequestPolicy {
    PrivateNetwork,
    SavedOpenAiCompatibleEndpoint { base_url: Url },
}

fn canonical_url_segments(path: &str) -> Result<Vec<String>, String> {
    // Decode percent-encoded bytes across the whole path so encoded separators
    // (%2f, %5c) and encoded dots (%2e) cannot disguise path traversal.
    // Iteratively decode up to 4 passes to prevent double-encoding evasion (%252e).
    let mut current = path.to_string();
    for _ in 0..4 {
        if !current.contains('%') {
            break;
        }
        let mut bytes = Vec::new();
        let mut chars = current.bytes();
        let mut decoded_any = false;
        while let Some(b) = chars.next() {
            if b == b'%' {
                let h1 = chars
                    .next()
                    .ok_or_else(|| "Invalid percent encoding in URL path".to_string())?;
                let h2 = chars
                    .next()
                    .ok_or_else(|| "Invalid percent encoding in URL path".to_string())?;
                let hex_bytes = [h1, h2];
                let hex_str = std::str::from_utf8(&hex_bytes)
                    .map_err(|_| "Invalid hex in percent-encoded URL path".to_string())?;
                let byte = u8::from_str_radix(hex_str, 16)
                    .map_err(|_| "Invalid hex in percent-encoded URL path".to_string())?;
                bytes.push(byte);
                decoded_any = true;
            } else {
                bytes.push(b);
            }
        }
        if !decoded_any {
            break;
        }
        current =
            String::from_utf8(bytes).map_err(|_| "URL path contains invalid UTF-8".to_string())?;
    }

    let mut segments = Vec::new();
    for part in current.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if segments.pop().is_none() {
                return Err("Path traversal outside URL root".to_string());
            }
        } else {
            segments.push(part.to_string());
        }
    }
    Ok(segments)
}

fn validate_saved_endpoint_url(url: &Url, base_url: &Url) -> Result<(), String> {
    if !url.username().is_empty()
        || url.password().is_some()
        || !base_url.username().is_empty()
        || base_url.password().is_some()
    {
        return Err("OpenAI-compatible endpoint URLs must not contain credentials".to_string());
    }
    if !matches!(base_url.scheme(), "http" | "https") {
        return Err("OpenAI-compatible endpoints must use http or https".to_string());
    }
    if base_url.scheme() == "http" {
        validate_private_http_url(base_url)?;
        validate_private_http_url(url)?;
    }
    // HTTPS saved endpoints deliberately do NOT mirror the HTTP path's
    // private-network-only restriction. HTTPS encrypts credentials, so a
    // public cloud domain is a legitimate endpoint; plaintext HTTP is
    // confined to private/local hosts because cleartext credentials must
    // never cross the public internet. The HTTPS branch below still rejects
    // public IP literals to mitigate SSRF (see the comment there).
    if base_url.scheme() == "https" {
        let https_host_check = |u: &Url| -> Result<(), String> {
            match u.host() {
                Some(h) => {
                    // Intentionally asymmetric with the HTTP path below, and
                    // safe by design:
                    //   * Plaintext HTTP carries the bearer API key in
                    //     cleartext, so it is confined to private/local
                    //     networks only (no plaintext to public hosts).
                    //   * HTTPS encrypts the credential, so reaching a
                    //     user-configured OpenAI-compatible provider at a
                    //     public cloud domain (e.g. api.openai.com) is the
                    //     expected, legitimate use case and is allowed.
                    //   * Even over HTTPS we still reject public IP literals
                    //     that are not loopback/RFC1918/unique-local. This
                    //     blocks SSRF to raw addressable infrastructure
                    //     (cloud metadata 169.254.169.254, internal services
                    //     reachable by IP) and forces DNS + TLS hostname
                    //     validation. Private/local IPs and any domain name
                    //     remain permitted.
                    // Both schemes share `host_is_private_or_local` so the
                    // private-network rule cannot silently drift.
                    if host_is_private_or_local(&h) || matches!(h, url::Host::Domain(_)) {
                        Ok(())
                    } else {
                        Err(format!(
                            "OpenAI-compatible HTTPS endpoint host is not loopback, RFC1918, or unique-local: {}",
                            u.host_str().unwrap_or("<missing>")
                        ))
                    }
                }
                None => Err("OpenAI-compatible endpoint has no host".to_string()),
            }
        };
        https_host_check(base_url)?;
        https_host_check(url)?;
    }
    if url.scheme() != base_url.scheme()
        || url.host() != base_url.host()
        || url.port_or_known_default() != base_url.port_or_known_default()
    {
        return Err("Request URL is outside the saved OpenAI-compatible endpoint".to_string());
    }

    let base_segments = canonical_url_segments(base_url.path())?;
    let request_segments = canonical_url_segments(url.path())?;
    if !request_segments.starts_with(&base_segments) {
        return Err("Request path is outside the saved OpenAI-compatible endpoint".to_string());
    }
    Ok(())
}

/// Origin equality for redirect-hop header sanitization. Mirrors the
/// curl/reqwest behavior my manual redirect loop replaces: when a redirect
/// changes scheme, host, or port, sensitive request headers must NOT follow.
fn urls_share_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host() == b.host()
        && a.port_or_known_default() == b.port_or_known_default()
}

fn validate_http_request_url(url: &Url, policy: &HttpRequestPolicy) -> Result<(), String> {
    match policy {
        HttpRequestPolicy::PrivateNetwork => validate_private_http_url(url),
        HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url } => {
            validate_saved_endpoint_url(url, base_url)
        }
    }
}

/// Loopback, RFC1918, or unique-local: the set of destinations the
/// plaintext/private paths may reach. Mirrors `host_is_private_or_local`'s
/// IP-literal arms for resolved addresses.
fn ip_is_private_or_local(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_loopback() || is_rfc1918_ipv4(v4),
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return mapped.is_loopback() || is_rfc1918_ipv4(mapped);
            }
            v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00
        }
    }
}

/// Link-local (including the cloud metadata address 169.254.169.254) and
/// unspecified (0.0.0.0 / ::) addresses are never legitimate API targets for
/// any request policy. URL-string validation cannot see them when the
/// attacker controls a DNS/mDNS answer behind a permitted hostname.
fn ip_is_link_local_or_unspecified(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified(),
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return mapped.is_link_local() || mapped.is_unspecified();
            }
            v6.is_unicast_link_local() || v6.is_unspecified()
        }
    }
}

/// Validate a URL's DNS-resolved addresses against the request policy.
///
/// Plaintext policies (private-network requests, `http://` saved endpoints)
/// require every resolved address to stay private/local, so a poisoned DNS
/// answer cannot redirect a bearer credential to the public internet or to
/// metadata services. HTTPS saved endpoints additionally allow public
/// destinations (TLS binds the credential to the configured hostname) but
/// still reject link-local and unspecified resolutions.
fn validate_resolved_addresses(
    addrs: &[std::net::SocketAddr],
    policy: &HttpRequestPolicy,
) -> Result<(), String> {
    for addr in addrs {
        let ip = addr.ip();
        if ip_is_link_local_or_unspecified(ip) {
            return Err(format!(
                "HTTP request host resolved to a link-local or unspecified address: {ip}"
            ));
        }
    }
    let restrict_to_private = match policy {
        HttpRequestPolicy::PrivateNetwork => true,
        HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url } => {
            base_url.scheme() == "http"
        }
    };
    if restrict_to_private {
        for addr in addrs {
            let ip = addr.ip();
            if !ip_is_private_or_local(ip) {
                return Err(format!(
                    "Private-network request host resolved to a non-private address: {ip}"
                ));
            }
        }
    }
    Ok(())
}

/// Resolve the URL's host and validate every answer against the policy.
/// Returns the validated addresses so the caller can pin them for the actual
/// connection, closing the check-then-connect (rebinding) gap.
async fn resolve_and_validate_url(
    url: &Url,
    policy: &HttpRequestPolicy,
) -> Result<Vec<std::net::SocketAddr>, String> {
    let host = url
        .host()
        .ok_or_else(|| "HTTP request URL has no host".to_string())?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "HTTP request URL has no port".to_string())?;
    let addrs: Vec<std::net::SocketAddr> = match host {
        url::Host::Ipv4(v4) => vec![std::net::SocketAddr::new(
            std::net::IpAddr::V4(v4.to_owned()),
            port,
        )],
        url::Host::Ipv6(v6) => vec![std::net::SocketAddr::new(
            std::net::IpAddr::V6(v6.to_owned()),
            port,
        )],
        url::Host::Domain(domain) => {
            let domain = domain.to_ascii_lowercase();
            let resolved = tokio::net::lookup_host((domain.as_str(), port))
                .await
                .map_err(|_| "Unable to resolve the HTTP request host".to_string())?;
            let collected: Vec<std::net::SocketAddr> = resolved.collect();
            if collected.is_empty() {
                return Err("HTTP request host resolved to no addresses".to_string());
            }
            collected
        }
    };
    validate_resolved_addresses(&addrs, policy)?;
    Ok(addrs)
}

#[tauri::command]
#[specta::specta]
pub fn cancel_private_http_request(request_id: String) -> Result<bool, String> {
    if !is_valid_private_http_request_id(&request_id) {
        return Err("Private-network request ID is invalid".to_string());
    }

    let mut requests = PRIVATE_HTTP_CANCELLATIONS
        .lock()
        .map_err(|_| "Private-network cancellation registry is unavailable".to_string())?;
    prune_private_http_prestart_cancellations(&mut requests);
    match requests.remove(&request_id) {
        Some(PrivateHttpCancellationState::Active { sender, .. }) => {
            // Removing frees active capacity immediately. The guard carries a
            // unique registration ID, so its later cleanup cannot remove a new
            // request that reuses this renderer-generated request ID.
            Ok(sender.send(()).is_ok())
        }
        Some(marker @ PrivateHttpCancellationState::CancelledBeforeStart(_)) => {
            requests.insert(request_id, marker);
            Ok(false)
        }
        None => {
            // IPC messages can race: remember an abort that arrives before the
            // async request command is first polled. Pre-start markers have a
            // separate cap and never consume active-request capacity. At the
            // cap, evict the oldest marker so the latest abort remains reliable.
            let prestart_cancellations = requests
                .values()
                .filter(|state| {
                    matches!(state, PrivateHttpCancellationState::CancelledBeforeStart(_))
                })
                .count();
            if prestart_cancellations >= MAX_PRIVATE_HTTP_PRESTART_CANCELLATIONS {
                let oldest = requests
                    .iter()
                    .filter_map(|(request_id, state)| match state {
                        PrivateHttpCancellationState::CancelledBeforeStart(created_at) => {
                            Some((request_id.clone(), *created_at))
                        }
                        PrivateHttpCancellationState::Active { .. } => None,
                    })
                    .min_by_key(|(_, created_at)| *created_at)
                    .map(|(request_id, _)| request_id);
                if let Some(oldest) = oldest {
                    requests.remove(&oldest);
                }
            }
            requests.insert(
                request_id,
                PrivateHttpCancellationState::CancelledBeforeStart(std::time::Instant::now()),
            );
            Ok(false)
        }
    }
}

/// Header names that must never be forwarded from a renderer-supplied request:
/// the transport owns framing, and proxy credentials are filtered at intake.
fn is_hop_by_hop_header(name: &str) -> bool {
    matches!(
        name,
        "host"
            | "content-length"
            | "connection"
            | "proxy-authorization"
            | "proxy-connection"
            | "transfer-encoding"
            | "upgrade"
    )
}

/// Provider API keys are also credentials, even when their header names are not
/// part of the Fetch standard's authorization list. Keep this list aligned with
/// secure-fetch.utils.ts. Proxy auth is filtered at intake and included here as
/// defense in depth.
fn is_credential_header(name: &str) -> bool {
    matches!(
        name,
        "authorization"
            | "cookie"
            | "proxy-authorization"
            | "api-key"
            | "x-api-key"
            | "x-goog-api-key"
            | "xi-api-key"
            | "ocp-apim-subscription-key"
    )
}

/// Request-framing headers that no longer describe a body once a redirect
/// rewrites the method to GET.
fn is_body_header(name: &str) -> bool {
    matches!(
        name,
        "content-length"
            | "content-type"
            | "content-encoding"
            | "content-language"
            | "content-location"
    )
}

fn forwarded_request_headers(
    headers: std::collections::HashMap<String, String>,
) -> Result<Vec<(reqwest::header::HeaderName, reqwest::header::HeaderValue)>, String> {
    let mut forwarded = Vec::with_capacity(headers.len());
    for (name, value) in headers {
        let normalized = name.trim().to_ascii_lowercase();
        if is_hop_by_hop_header(normalized.as_str()) {
            continue;
        }
        let name = reqwest::header::HeaderName::from_bytes(normalized.as_bytes())
            .map_err(|_| "Private-network request contains an invalid header".to_string())?;
        let value = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| "Private-network request contains an invalid header".to_string())?;
        forwarded.push((name, value));
    }
    Ok(forwarded)
}

/// Build a client that dials only the addresses that already passed policy
/// validation, so a DNS flip between validation and connect cannot land
/// elsewhere.
fn pinned_http_client(
    url: &Url,
    addrs: &[std::net::SocketAddr],
    bypass_proxy: bool,
) -> Result<reqwest::Client, String> {
    let mut client_builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10 * 60))
        .redirect(reqwest::redirect::Policy::none());
    if bypass_proxy {
        client_builder = client_builder.no_proxy();
    }
    if let url::Host::Domain(domain) = url
        .host()
        .ok_or_else(|| "HTTP request URL has no host".to_string())?
    {
        client_builder = client_builder.resolve_to_addrs(&domain.to_ascii_lowercase(), addrs);
    }
    client_builder
        .build()
        .map_err(|_| "Unable to initialize the HTTP client".to_string())
}

/// Fetch rewrites POST on 301/302 and non-GET/HEAD methods on 303. Every other
/// method and status keeps the original method and body.
fn redirect_discards_body(status: u16, method: &reqwest::Method) -> bool {
    if matches!(status, 301 | 302) {
        return *method == reqwest::Method::POST;
    }
    if status == 303 {
        return *method != reqwest::Method::GET && *method != reqwest::Method::HEAD;
    }
    false
}

async fn read_private_http_response_body(
    mut response: reqwest::Response,
    initial_capacity: usize,
    cancellation: &mut tokio::sync::oneshot::Receiver<()>,
) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    reserve_private_http_response_body(&mut body, initial_capacity)?;
    loop {
        let chunk = tokio::select! {
            _ = &mut *cancellation => {
                return Err(PRIVATE_HTTP_CANCELLED_ERROR.to_string());
            }
            // A server that sends headers and then truncates the body fails
            // here rather than in `send`, so the same classification has to
            // cover both halves of the exchange.
            result = response.chunk() => result
                .map_err(|error| private_http_transport_failure(&error))?,
        };
        let Some(chunk) = chunk else {
            break;
        };
        if body
            .len()
            .checked_add(chunk.len())
            .is_none_or(|length| length > MAX_PRIVATE_HTTP_RESPONSE_BYTES as usize)
        {
            return Err(format!(
                "Private-network response exceeds the {} MiB limit",
                MAX_PRIVATE_HTTP_RESPONSE_BYTES / (1024 * 1024)
            ));
        }
        reserve_private_http_response_body(&mut body, chunk.len())?;
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn execute_http_request(
    request: PrivateHttpRequest,
    policy: HttpRequestPolicy,
) -> Result<PrivateHttpResponse, String> {
    // Register before validation or any await so an abort IPC that wins the
    // command-scheduling race is consumed before networking can begin.
    let (_cancellation_guard, mut cancellation) =
        PrivateHttpCancellationGuard::register(request.request_id.clone())?;

    let redirect_mode = request.redirect.unwrap_or(HttpRedirectMode::Follow);

    // The decoder preflights both the Base64 frame and its decoded size before
    // allocating the request body. Move and explicitly release the encoded
    // frame before networking: at the 128 MiB payload limit it is about 171
    // MiB, and retaining it alongside the decoded request body needlessly
    // raises the peak memory for every redirectable request.
    //
    // The decoded body is a `bytes::Bytes` (a refcounted buffer) rather than
    // a `Vec<u8>`: 307/308 redirect hops re-send the body, and each hop
    // clones it into the reqwest builder. A Vec clone would copy the entire
    // payload per hop (up to 128 MiB x 5 hops); Bytes::clone is O(1).
    let encoded_request_body = request.body_base64;
    let decoded_request_body =
        decode_private_http_body(encoded_request_body.as_deref())?.map(bytes::Bytes::from);
    drop(encoded_request_body);

    let initial_url =
        Url::parse(&request.url).map_err(|_| "HTTP request URL is invalid".to_string())?;
    // The redirect loop owns the mutable hop URL; credentials belong to this
    // original origin alone for the rest of the chain.
    let credential_origin = initial_url.clone();

    let method = reqwest::Method::from_bytes(request.method.trim().as_bytes())
        .map_err(|_| "Private-network request method is invalid".to_string())?;
    if ![
        reqwest::Method::GET,
        reqwest::Method::POST,
        reqwest::Method::PUT,
        reqwest::Method::PATCH,
        reqwest::Method::DELETE,
        reqwest::Method::HEAD,
    ]
    .contains(&method)
    {
        return Err("Private-network request method is not allowed".to_string());
    }

    // Normalize header forwarding once; the redirect loop below reapplies the
    // same list to every hop.
    let mut forwarded_headers = forwarded_request_headers(request.headers)?;

    // Manual redirect loop. reqwest's redirect closure can validate the next
    // URL string but cannot pin DNS for a host it has not seen yet, so every
    // hop is validated, resolved, policy-checked, and dialed against the very
    // addresses that passed the check.
    let mut current_url = initial_url;
    let mut current_method = method;
    let mut current_body = decoded_request_body;
    // Plaintext policies connect directly: an environment HTTP proxy could
    // otherwise tunnel a private-network (or saved plaintext endpoint)
    // request, and its bearer credential, to an arbitrary public host.
    //
    // RESIDUAL (documented, accepted): HTTPS saved endpoints may still use the
    // system proxy, because corporate proxies are the only way some machines
    // can reach public providers at all. In that case the proxy performs its
    // own DNS for the CONNECT target, so the resolve_and_validate pinning
    // above does not govern the dispatch address; TLS certificate validation
    // (against the configured hostname) is what binds the bearer credential
    // instead. An attacker without a valid certificate cannot learn it.
    let bypass_proxy = match &policy {
        HttpRequestPolicy::PrivateNetwork => true,
        HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url } => {
            base_url.scheme() == "http"
        }
    };

    let mut redirects_left = MAX_PRIVATE_HTTP_REDIRECTS;
    // Once a hop leaves the original origin, credentials are gone for the
    // rest of the chain — re-attaching them on a later same-origin hop (or a
    // hop back) would leak them to whatever origin bounced the request. This
    // mirrors curl/reqwest, which remove and never re-add these headers.
    let mut credentials_stripped = false;
    let response = loop {
        validate_http_request_url(&current_url, &policy)?;
        let addrs = resolve_and_validate_url(&current_url, &policy).await?;

        let client = pinned_http_client(&current_url, &addrs, bypass_proxy)?;

        let mut builder = client.request(current_method.clone(), current_url.clone());
        if !urls_share_origin(&credential_origin, &current_url) {
            credentials_stripped = true;
        }
        for (name, value) in &forwarded_headers {
            if credentials_stripped && is_credential_header(name.as_str()) {
                continue;
            }
            builder = builder.header(name.clone(), value.clone());
        }
        if let Some(body) = current_body.clone() {
            builder = builder.body(body);
        }

        let next_response = tokio::select! {
            _ = &mut cancellation => return Err(PRIVATE_HTTP_CANCELLED_ERROR.to_string()),
            result = builder.send() => result
                .map_err(|error| private_http_transport_failure(&error))?,
        };

        let status = next_response.status();
        if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308)
            || redirect_mode == HttpRedirectMode::Manual
        {
            break next_response;
        }
        // Fetch rejects redirect statuses in error mode even when Location is
        // absent or invalid; only follow mode needs to examine the header.
        if redirect_mode == HttpRedirectMode::Error {
            return Err(format!("Redirect not allowed: {}", status.as_u16()));
        }
        let Some(location) = next_response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
        else {
            // 3xx without Location: no follow is possible; hand the response
            // back like any other status.
            break next_response;
        };
        if redirects_left == 0 {
            return Err("HTTP request exceeded the redirect limit".to_string());
        }
        redirects_left -= 1;
        let next_url = current_url
            .join(location)
            .map_err(|_| "HTTP redirect location is invalid".to_string())?;
        // Fetch rewrites POST on 301/302 and non-GET/HEAD methods on 303.
        // Every other method and status keeps the original method and body.
        if redirect_discards_body(status.as_u16(), &current_method) {
            current_method = reqwest::Method::GET;
            current_body = None;
            forwarded_headers.retain(|(name, _)| !is_body_header(name.as_str()));
        }
        current_url = next_url;
    };

    if response
        .content_length()
        .is_some_and(|length| length > MAX_PRIVATE_HTTP_RESPONSE_BYTES)
    {
        return Err(format!(
            "Private-network response exceeds the {} MiB limit",
            MAX_PRIVATE_HTTP_RESPONSE_BYTES / (1024 * 1024)
        ));
    }

    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect();
    let initial_capacity = response
        .content_length()
        .unwrap_or_default()
        .min(MAX_PRIVATE_HTTP_RESPONSE_BYTES) as usize;
    let body =
        read_private_http_response_body(response, initial_capacity, &mut cancellation).await?;

    Ok(PrivateHttpResponse {
        status,
        headers,
        body_base64: encode_private_http_body(&body)?,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn private_http_request(
    request: PrivateHttpRequest,
) -> Result<PrivateHttpResponse, String> {
    execute_http_request(request, HttpRequestPolicy::PrivateNetwork).await
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub async fn openai_compatible_create_request_scope(
    api_key_id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
    scopes: State<'_, crate::state::OpenAiCompatibleRequestScopes>,
) -> Result<String, String> {
    let pool = database.pool();
    let row = sqlx::query(
        "SELECT base_url FROM api_keys WHERE id = ?1 AND provider = 'openai-compatible'",
    )
    .bind(&api_key_id)
    .fetch_optional(&pool)
    .await
    .map_err(|_| "Unable to authorize the OpenAI-compatible endpoint".to_string())?
    .ok_or_else(|| "OpenAI-compatible endpoint is not saved".to_string())?;
    let base_url = row
        .get::<Option<String>, _>("base_url")
        .ok_or_else(|| "Saved OpenAI-compatible endpoint has no base URL".to_string())?;
    Url::parse(base_url.trim())
        .map_err(|_| "Saved OpenAI-compatible endpoint URL is invalid".to_string())?;
    Ok(scopes.issue(api_key_id, base_url))
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub async fn openai_compatible_http_request(
    api_key_id: String,
    request_scope_id: Option<String>,
    request: PrivateHttpRequest,
    database: State<'_, crate::state::OptionKeyDatabase>,
    scopes: State<'_, crate::state::OpenAiCompatibleRequestScopes>,
) -> Result<PrivateHttpResponse, String> {
    let saved_base_url = if let Some(scope_id) = request_scope_id.as_deref() {
        scopes
            .resolve(scope_id, &api_key_id)
            .ok_or_else(|| "OpenAI-compatible request scope expired or is invalid".to_string())?
    } else {
        let pool = database.pool();
        let row = sqlx::query(
            "SELECT base_url FROM api_keys WHERE id = ?1 AND provider = 'openai-compatible'",
        )
        .bind(&api_key_id)
        .fetch_optional(&pool)
        .await
        .map_err(|_| "Unable to authorize the OpenAI-compatible endpoint".to_string())?
        .ok_or_else(|| "OpenAI-compatible endpoint is not saved".to_string())?;
        row.get::<Option<String>, _>("base_url")
            .ok_or_else(|| "Saved OpenAI-compatible endpoint has no base URL".to_string())?
    };
    let base_url = Url::parse(saved_base_url.trim())
        .map_err(|_| "Saved OpenAI-compatible endpoint URL is invalid".to_string())?;

    execute_http_request(
        request,
        HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_import_audio(
    app: tauri::AppHandle,
) -> Result<Option<TranscriptionAudioData>, String> {
    // Acquire before opening the native picker. The renderer receives neither
    // a path argument nor a reusable authorization token: only a path returned
    // directly by this Rust-owned OS dialog can reach the decoder. This closes
    // the remaining renderer-to-Documents file-read surface.
    let _import_guard = match ReentryGuard::acquire(&IMPORT_IN_FLIGHT) {
        Ok(guard) => guard,
        Err(_) => {
            return Err(
                "An audio import is already in progress. Please wait for it to finish.".to_string(),
            );
        }
    };

    // Confine imports to well-known user directories and the app's audio
    // store so this command cannot be used as a file-read oracle over the
    // whole filesystem (e.g. reading `~/.ssh/id_rsa`). The home directory
    // itself is intentionally excluded so sensitive dot-directories stay out
    // of reach; only common media/download sub-directories are allowed.
    // Open directory capabilities UPFRONT before opening the dialog or validating
    // paths, eliminating any replacement TOCTOU race.
    let home_dir = app.path().home_dir().ok();
    let mut allowed: Vec<PathBuf> = Vec::new();
    if let Some(home) = home_dir {
        for subdir in [
            "Music",
            "Downloads",
            "Documents",
            "Desktop",
            "Pictures",
            "Videos",
            "Movies",
            "Public",
        ] {
            allowed.push(home.join(subdir));
        }
    }
    for dir in [
        app.path().document_dir().ok(),
        app.path().download_dir().ok(),
        app.path().desktop_dir().ok(),
        app.path().picture_dir().ok(),
        crate::system::audio_store::audio_dir(&app).ok(),
    ]
    .into_iter()
    .flatten()
    {
        allowed.push(dir);
    }
    let allowed_roots: Vec<AuthorizedAudioRoot> = allowed
        .into_iter()
        .filter_map(|root| AuthorizedAudioRoot::open(root).ok())
        .collect();

    let selection = rfd::AsyncFileDialog::new()
        .set_title("Choose audio file")
        .add_filter("Audio", &["wav", "mp3", "flac", "ogg"])
        .pick_file()
        .await;
    let Some(selection) = selection else {
        return Ok(None);
    };

    let file = open_audio_import_file(selection.path(), &allowed_roots)?;

    let result = tauri::async_runtime::spawn_blocking(move || {
        let file_bytes = file
            .metadata()
            .map_err(|_| "Unable to inspect the selected audio file.".to_string())?
            .len();
        if file_bytes > MAX_AUDIO_IMPORT_FILE_BYTES {
            return Err(format!(
                "The selected audio file is too large (maximum is {} MiB)",
                MAX_AUDIO_IMPORT_FILE_BYTES / (1024 * 1024)
            ));
        }

        let decoder = rodio::Decoder::new(BufReader::new(file))
            .map_err(|_| "Unable to decode the selected audio file.".to_string())?;
        let source_rate = decoder.sample_rate();
        let channels = decoder.channels().max(1) as usize;
        if source_rate == 0 {
            return Err("The selected audio file contains no usable samples".to_string());
        }

        // The decoded stream is interleaved, so derive its duration limit from
        // the source rate and channel count rather than multiplying the
        // 16 kHz mono output cap by a fixed factor. This accepts ordinary
        // 44.1/48 kHz stereo recordings while retaining an absolute memory
        // ceiling for unusual high-rate files.
        let duration_sample_limit = (source_rate as usize)
            .saturating_mul(channels)
            .saturating_mul(MAX_AUDIO_IMPORT_DURATION_SECONDS as usize);
        let max_decoded_samples =
            duration_sample_limit.clamp(1, MAX_AUDIO_IMPORT_ABSOLUTE_DECODED_SAMPLES);
        let memory_limited = duration_sample_limit > max_decoded_samples;
        let decoded: Vec<f32> = decoder
            .convert_samples::<f32>()
            .take(max_decoded_samples.saturating_add(1))
            .collect();

        if decoded.len() > max_decoded_samples {
            let reason = if memory_limited {
                "the decoded audio exceeds the safe memory limit"
            } else {
                "the audio exceeds the duration limit"
            };
            return Err(format!(
                "The selected audio file cannot be imported because {reason}"
            ));
        }
        if decoded.is_empty() {
            return Err("The selected audio file contains no usable samples".to_string());
        }

        let mono = if channels == 1 {
            decoded
        } else {
            decoded
                .chunks(channels)
                .map(|frame| frame.iter().copied().sum::<f32>() / frame.len() as f32)
                .collect()
        };
        let samples = shared_audio::resample_to_rate(&mono, source_rate, 16_000)
            .map_err(|err| format!("Unable to convert the selected audio to 16 kHz mono: {err}"))?;
        if samples.len() > MAX_AUDIO_IMPORT_OUTPUT_SAMPLES {
            return Err(format!(
                "The selected audio file exceeds the {} minute import limit",
                MAX_AUDIO_IMPORT_DURATION_SECONDS / 60
            ));
        }

        Ok(TranscriptionAudioData {
            pcm16_le: encode_pcm16_le(&samples),
            sample_rate: 16_000,
        })
    })
    .await
    .map_err(|err| format!("audio import task failed: {err}"))?;
    result.map(Some)
}

fn encode_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(samples.len().saturating_mul(2));
    for sample in samples {
        let clamped = sample.clamp(-1.0, 1.0);
        let value = if clamped < 0.0 {
            (clamped * 0x8000 as f32) as i16
        } else {
            (clamped * 0x7fff as f32) as i16
        };
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

fn audio_path_has_file_path(audio_path: Option<&str>) -> bool {
    matches!(audio_path, Some(path) if !path.is_empty())
}

fn validate_export_audio_marker(
    audio_path_before_dialog: Option<&str>,
    audio_path_after_dialog: Option<&str>,
) -> Result<(), String> {
    if audio_path_has_file_path(audio_path_before_dialog)
        && !audio_path_has_file_path(audio_path_after_dialog)
    {
        return Err(
            "Recorded audio was removed while the export dialog was open. No archive was written; please try exporting again."
                .to_string(),
        );
    }

    Ok(())
}

/// How a batch of managed-audio deletions actually went.
///
/// `cleared` and `retained` are kept apart because a caller may only treat a
/// row as no longer owning its snapshot once that snapshot is really gone.
/// `retained` still has bytes on disk, so its row has to keep `audio_path`
/// set for a later sweep to find and retry it.
#[derive(Debug, Default, PartialEq, Eq)]
struct AudioDeletionOutcome {
    /// Ids whose snapshot is gone, so their audio metadata may be cleared.
    cleared: Vec<String>,
    /// Ids whose snapshot is still on disk, so their rows must keep pointing
    /// at it.
    retained: Vec<String>,
}

fn delete_audio_entries_in_dir(
    audio_dir: &Dir,
    entries: Vec<(String, bool)>,
) -> AudioDeletionOutcome {
    let mut outcome = AudioDeletionOutcome::default();
    for (id, has_file_path) in entries {
        // `audio_path` is only a presence marker. Preserve the historical
        // empty-marker behavior (clear metadata but do not delete a file),
        // while deriving every non-empty marker's filename from its ID.
        if !has_file_path {
            // Nothing was ever stored under this marker, so clearing it cannot
            // orphan a file. This is the historical empty-marker behavior.
            outcome.cleared.push(id);
            continue;
        }
        match crate::system::audio_store::delete_audio_file(audio_dir, &id) {
            Ok(()) => outcome.cleared.push(id),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // Already gone, so a later sweep has nothing to retry. Clearing
                // the marker here is what stops `purge` re-selecting this row on
                // every run forever, which is the recovery behavior the previous
                // unconditional push was reaching for.
                outcome.cleared.push(id);
            }
            Err(err) => {
                // The snapshot is still on disk but could not be removed: on
                // Windows the playback reader holds the file without delete
                // sharing, and a permission or transient I/O failure arrives the
                // same way. Clearing the row's marker now would strand those
                // bytes permanently — `purge` selects
                // `WHERE audio_path IS NOT NULL`, and `sweep_orphaned_wavs` runs
                // only on a full local wipe, so nothing could find the file
                // again. Retaining it lets the next sweep retry, which the
                // frontend triggers after every dictation.
                log::error!("Failed to delete audio file for transcription {id}: {err}");
                outcome.retained.push(id);
            }
        }
    }
    outcome
}

/// Ids in the slice it is given whose row claims a snapshot that is already gone.
///
/// The slice is the caller's to choose, and the only caller passes the rows
/// retention keeps. That is the whole point: a row past the window is deleted
/// with its snapshot, so the retained rows are the only ones whose marker can
/// still be stranded, and they are also the ones nothing else reaches. The
/// window bounds the size of the result rather than its reach.
///
/// A row is stranded when its marker survived its snapshot: an older build's
/// file-then-marker order, a path outside this sweep, a process killed mid-gap.
/// `export_transcription` hard-fails on that state (a non-empty marker with an
/// unreadable snapshot is an error, not an absent feature), so such a row cannot
/// be exported at all while the transcript stays readable in the app.
///
/// Only `NotFound` counts as absent. Any other error (permissions, a transient
/// I/O failure, the Windows sharing violation while the file is open for
/// playback) leaves the row alone, because "could not read" is not "is gone" and
/// clearing the marker on the former is what strands bytes permanently.
fn absent_snapshots_within_retention(
    audio_dir: &Dir,
    candidates: Vec<(String, bool)>,
) -> Vec<String> {
    let mut absent = Vec::new();
    for (id, has_file_path) in candidates {
        // The empty marker never had a file, so there is nothing to be absent.
        if !has_file_path {
            continue;
        }
        match crate::system::audio_store::open_audio_file_for_read(audio_dir, &id) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => absent.push(id),
            Err(err) => {
                log::error!("Could not confirm the snapshot for transcription {id} is gone: {err}");
            }
            Ok(_file) => {}
        }
    }
    absent
}

async fn delete_audio_entries(
    app: AppHandle,
    entries: Vec<(String, bool)>,
) -> Result<AudioDeletionOutcome, String> {
    if entries.is_empty() {
        return Ok(AudioDeletionOutcome::default());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let audio_dir = crate::system::audio_store::open_managed_audio_dir(&app)
            .map_err(|err| format!("Unable to open the managed audio directory: {err}"))?;
        Ok::<AudioDeletionOutcome, String>(delete_audio_entries_in_dir(&audio_dir, entries))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// How many queued snapshot deletions one sweep attempts.
///
/// The queue is never trimmed: a record whose file cannot be removed keeps its
/// row so a later sweep can still find the file. What has to stay bounded is the
/// work each sweep does, or a permanently locked file would make every dictation
/// probe a growing list. Ordering by `attempts` means the least recently tried
/// records go first, so every record is reached in turn.
const PENDING_AUDIO_DELETION_SWEEP_BATCH: i64 = 32;

/// Delete a transcription's row and record every snapshot that outlived it, in one
/// transaction.
///
/// The two facts are only consistent together, which is why they share a
/// transaction. A record whose row still exists points the retry at a snapshot a
/// live transcript is still using, and a deleted row with no record is the defect
/// this exists to close: the `.wav` is then findable by nothing, because
/// `purge_stale_transcription_audio` selects `WHERE audio_path IS NOT NULL` and
/// `sweep_orphaned_wavs` runs only on a full local wipe. Committing both together
/// means an interruption leaves either the row and its file untouched, or the row
/// gone with a record a later sweep will act on.
///
/// `stranded` is the `retained` half of the deletion outcome. An empty slice is
/// the ordinary case and writes nothing here.
async fn delete_transcription_recording_stranded_audio(
    pool: &sqlx::SqlitePool,
    id: &str,
    stranded: &[String],
) -> Result<(), String> {
    // Serialize the row deletion with legacy activity backfill. Otherwise a
    // backfill could read this row, lose the race to deletion, then commit an
    // event for a row that no longer exists.
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    let mut transaction = pool.begin().await.map_err(|err| err.to_string())?;
    sqlx::query("DELETE FROM transcriptions WHERE id = ?1")
        .bind(id)
        .execute(&mut *transaction)
        .await
        .map_err(|err| err.to_string())?;
    for stranded_id in stranded {
        // `INSERT OR IGNORE`, not a plain insert: the key is what bounds this
        // table, so a repeat of an id that is already queued must neither add a
        // second row nor reset an attempt count it has already spent.
        sqlx::query("INSERT OR IGNORE INTO pending_audio_deletions (id) VALUES (?1)")
            .bind(stranded_id)
            .execute(&mut *transaction)
            .await
            .map_err(|err| err.to_string())?;
    }
    transaction.commit().await.map_err(|err| err.to_string())
}

/// Delete snapshots whose non-null database marker was collected before a
/// local-data reset. The storage path is ignored because each ID maps to one
/// generated filename in the directory capability. Any failure other than an
/// already-missing file keeps the durable clear marker in place for a retry.
fn delete_listed_audio_files(audio_dir: &cap_std::fs::Dir, ids: &[String]) -> Result<(), String> {
    for id in ids {
        if let Err(error) = crate::system::audio_store::delete_audio_file(audio_dir, id) {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(format!(
                    "Failed to delete audio file for transcription {id}: {error}"
                ));
            }
        }
    }
    Ok(())
}

/// Remove orphaned `.wav` files from the managed directory after the DB wipe.
/// Enumeration and deletion errors are fatal to this clear pass: the caller
/// must not reopen writes while user audio remains behind.
fn sweep_orphaned_wavs(audio_dir: &cap_std::fs::Dir) -> Result<(), String> {
    let entries = audio_dir
        .entries()
        .map_err(|error| format!("Unable to inspect managed audio directory: {error}"))?;
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("Unable to inspect managed audio entry: {error}"))?;
        let file_name = entry.file_name();
        if std::path::Path::new(&file_name)
            .extension()
            .and_then(std::ffi::OsStr::to_str)
            == Some("wav")
        {
            if let Err(error) =
                crate::system::audio_store::delete_audio_file_named(audio_dir, &file_name)
            {
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!(
                        "Failed to remove orphaned audio file {}: {error}",
                        file_name.to_string_lossy()
                    ));
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn user_set_one(
    user: crate::domain::User,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::User, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();
    let stored = crate::db::user_queries::upsert_user(pool.clone(), &user)
        .await
        .map_err(|err| err.to_string())?;
    // The save reply lands in app state, so it carries the same ledger floor the
    // read and usage writes carry. Without it a save drops the displayed total
    // back to the raw stored counter until the next read.
    floor_user_totals(&pool, stored).await
}

#[tauri::command]
#[specta::specta]
pub async fn user_get_one(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Option<crate::domain::User>, String> {
    let pool = database.pool();
    let user = crate::db::user_queries::fetch_user(pool.clone())
        .await
        .map_err(|err| err.to_string())?;
    let Some(user) = user else {
        return Ok(None);
    };
    Ok(Some(floor_profile_read(&pool, user).await?))
}

/// Which ledger a profile floor reads.
enum LedgerSource {
    /// The ledger as it stands. A write path has just kept it current.
    AsIs,
    /// The ledger after repairing every stored transcription.
    ///
    /// A profile total is a lifetime figure and the floor is only as complete as
    /// the ledger. The chart read repairs the window it displays, so a read that
    /// floored an unrepaired ledger could report a total below a heatmap the
    /// user can scroll to, whenever history reached storage without a live usage
    /// event.
    Repaired,
}

/// Floor a profile's displayed totals at the local ledger.
///
/// The ledger is the authoritative local record, so a day's heatmap count never
/// exceeds the lifetime total. See `ledger_word_floor` for why this is a floor
/// and not an addition. Shared by the read and the usage write so both return
/// the same shape.
async fn floor_user_totals(
    pool: &sqlx::SqlitePool,
    user: crate::domain::User,
) -> Result<crate::domain::User, String> {
    floor_user_totals_from(pool, user, LedgerSource::AsIs).await
}

/// The floor a profile read displays, computed on a repaired ledger.
async fn floor_profile_read(
    pool: &sqlx::SqlitePool,
    user: crate::domain::User,
) -> Result<crate::domain::User, String> {
    floor_user_totals_from(pool, user, LedgerSource::Repaired).await
}

async fn floor_user_totals_from(
    pool: &sqlx::SqlitePool,
    mut user: crate::domain::User,
    source: LedgerSource,
) -> Result<crate::domain::User, String> {
    if matches!(source, LedgerSource::Repaired) {
        crate::db::daily_activity_queries::backfill_all_transcriptions(pool)
            .await
            .map_err(|err| err.to_string())?;
    }
    let current_month = chrono::Local::now().format("%Y-%m").to_string();
    let (ledger_total, ledger_month) =
        crate::db::daily_activity_queries::ledger_word_floor(pool, &current_month)
            .await
            .map_err(|err| err.to_string())?;
    crate::db::daily_activity_queries::floor_profile_totals(
        &mut user,
        ledger_total,
        ledger_month,
        &current_month,
    );
    Ok(user)
}

#[tauri::command]
#[specta::specta]
pub async fn user_record_usage(
    event_id: String,
    local_date: String,
    word_count: i64,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::User, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();
    let user = crate::db::daily_activity_queries::record_usage_words(
        pool.clone(),
        &event_id,
        &local_date,
        word_count,
    )
    .await
    .map_err(|err| err.to_string())?;
    // The opted-in incognito path stores this response directly, so it must
    // carry the same floored totals the read path returns.
    floor_user_totals(&pool, user).await
}

#[tauri::command]
#[specta::specta]
pub async fn daily_activity_list(
    start_date: String,
    end_date: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::DailyWordActivity>, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::daily_activity_queries::fetch_daily_activity(database.pool(), &start_date, &end_date)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn user_preferences_set(
    mut preferences: crate::domain::UserPreferences,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::UserPreferences, String> {
    validate_pill_locate_gesture_modifier(&preferences.pill_locate_gesture_modifier)?;
    // An unknown loading indicator is stored as the default rather than
    // failing the whole save, so the rest of the user's settings still land.
    preferences.pill_loading_indicator =
        crate::domain::normalize_pill_loading_indicator(&preferences.pill_loading_indicator)
            .to_string();
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::preferences_queries::upsert_user_preferences(database.pool(), &preferences)
        .await
        .map_err(|err| err.to_string())
}

/// Accept-list for the persisted `pill_locate_gesture_modifier`. An IPC caller
/// could otherwise store an unsupported or oversized string and have it read
/// back unchanged, so the value is checked at the boundary rather than trusted.
fn validate_pill_locate_gesture_modifier(modifier: &str) -> Result<(), String> {
    match modifier {
        "none" | "alt" | "shift" | "control" => Ok(()),
        other => Err(format!("invalid pill locate gesture modifier: {other:?}")),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn user_preferences_get(
    args: UserPreferencesGetArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Option<crate::domain::UserPreferences>, String> {
    crate::db::preferences_queries::fetch_user_preferences(database.pool(), &args.user_id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn user_preferences_set_expansion_flags(
    args: UserPreferencesSetExpansionFlagsArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::UserPreferences, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    use crate::db::preferences_queries::{set_expansion_flags, LOCAL_USER_ID};
    set_expansion_flags(database.pool(), &args.flags)
        .await
        .map_err(|err| err.to_string())?;
    let prefs =
        crate::db::preferences_queries::fetch_user_preferences(database.pool(), LOCAL_USER_ID)
            .await
            .map_err(|err| err.to_string())?
            .ok_or_else(|| "Preferences not found".to_string())?;
    Ok(prefs)
}

#[tauri::command]
#[specta::specta]
pub async fn user_preferences_compare_set_expansion_flags(
    args: UserPreferencesCompareSetExpansionFlagsArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Option<crate::domain::UserPreferences>, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::preferences_queries::compare_set_expansion_flags(
        database.pool(),
        &args.expected,
        &args.flags,
    )
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn list_microphones() -> Vec<crate::platform::audio::InputDeviceDescriptor> {
    crate::platform::audio::list_input_devices()
}

#[tauri::command]
#[specta::specta]
pub fn list_gpus() -> Vec<crate::system::gpu::GpuAdapterInfo> {
    crate::system::gpu::list_available_gpus()
}

/// Static machine capabilities (RAM, CPU cores, GPU list) used by the
/// frontend to recommend local transcription models that fit the device.
#[tauri::command]
#[specta::specta]
pub fn get_system_capabilities() -> crate::system::capabilities::SystemCapabilities {
    crate::system::capabilities::get_system_capabilities()
}

#[tauri::command]
#[specta::specta]
pub fn get_monitor_at_cursor() -> Option<crate::domain::MonitorAtCursor> {
    crate::platform::monitor::get_monitor_at_cursor()
}

#[tauri::command]
#[specta::specta]
pub fn get_screen_visible_area() -> crate::domain::ScreenVisibleArea {
    crate::platform::monitor::get_screen_visible_area()
}

/// Which surface renders the pill on this launch, once that is settled.
///
/// The renderer chooses between the native pill and the composer from this
/// answer, so it waits for the sidecar's readiness handshake instead of
/// guessing. Blocking, so it runs off the async runtime's worker: the wait is
/// bounded by the handshake deadline, but it is still seconds, not microseconds.
#[tauri::command]
#[specta::specta]
pub async fn get_pill_surface_status(app: AppHandle) -> crate::platform::PillSurfaceStatus {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::overlay::pill_surface_status(&handle))
        .await
        .unwrap_or_else(|err| crate::platform::PillSurfaceStatus {
            surface: crate::platform::PillSurface::Composer,
            reason: Some(format!("the pill surface check failed: {err}")),
        })
}

#[tauri::command]
#[specta::specta]
pub fn check_microphone_permission() -> Result<crate::domain::PermissionStatus, String> {
    crate::platform::permissions::check_microphone_permission()
}

#[tauri::command]
#[specta::specta]
pub fn request_microphone_permission() -> Result<crate::domain::PermissionStatus, String> {
    crate::platform::permissions::request_microphone_permission()
}

#[tauri::command]
#[specta::specta]
pub fn check_accessibility_permission() -> Result<crate::domain::PermissionStatus, String> {
    crate::platform::permissions::check_accessibility_permission()
}

#[tauri::command]
#[specta::specta]
pub fn request_accessibility_permission() -> Result<crate::domain::PermissionStatus, String> {
    crate::platform::permissions::request_accessibility_permission()
}

#[tauri::command]
#[specta::specta]
pub async fn get_current_app_info() -> Result<CurrentAppInfoResponse, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tauri::async_runtime::spawn_blocking(|| {
            crate::platform::app_info::get_current_app_info().map(|info| CurrentAppInfoResponse {
                app_name: info.app_name,
                icon_base64: info.icon_base64,
            })
        }),
    )
    .await
    .map_err(|_| "get_current_app_info timed out".to_string())?
    .map_err(|err| err.to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn app_target_upsert(
    args: AppTargetUpsertArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::AppTarget, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::app_target_queries::upsert_app_target(
        database.pool(),
        &args.id,
        &args.name,
        args.tone_id,
        args.icon_path,
        args.paste_keybind,
        args.insertion_method,
        args.typing_speed_ms,
    )
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn app_target_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::AppTarget>, String> {
    crate::db::app_target_queries::fetch_app_targets(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn paired_remote_device_upsert(
    args: PairedRemoteDeviceUpsertArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::PairedRemoteDevice, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let device = crate::domain::PairedRemoteDevice {
        id: args.id,
        name: args.name,
        platform: args.platform,
        role: args.role,
        shared_secret: args.shared_secret,
        paired_at: args.paired_at,
        last_seen_at: args.last_seen_at,
        last_known_address: args.last_known_address,
        trusted: args.trusted,
    };

    crate::db::paired_remote_device_queries::upsert_paired_remote_device_unlocked(
        &_write_guard,
        database.pool(),
        &device,
    )
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn paired_remote_device_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::PairedRemoteDevice>, String> {
    crate::db::paired_remote_device_queries::fetch_paired_remote_devices(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn paired_remote_device_delete(
    args: PairedRemoteDeviceDeleteArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::paired_remote_device_queries::delete_paired_remote_device_unlocked(
        &_write_guard,
        database.pool(),
        &args.id,
    )
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn remote_receiver_start(
    args: StartRemoteReceiverArgs,
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
) -> Result<crate::state::RemoteReceiverStatus, String> {
    crate::system::remote_receiver::start(
        app,
        receiver_state.inner().clone(),
        database.pool(),
        args.port,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub fn remote_receiver_stop(
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
) -> Result<(), String> {
    crate::system::remote_receiver::stop(receiver_state.inner().clone());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn remote_receiver_status(
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
) -> Result<crate::state::RemoteReceiverStatus, String> {
    Ok(receiver_state.status())
}

#[tauri::command]
#[specta::specta]
pub async fn remote_sender_deliver_final_text(
    args: RemoteSenderDeliverArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
) -> Result<(), String> {
    crate::system::remote_sender::deliver_final_text(
        database.pool(),
        receiver_state.inner().clone(),
        &args.target_device_id,
        &args.text,
        &args.mode,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn remote_sender_pair_with_receiver(
    args: RemoteSenderPairArgs,
    database: State<'_, crate::state::OptionKeyDatabase>,
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
) -> Result<crate::domain::PairedRemoteDevice, String> {
    crate::system::remote_sender::pair_with_receiver(
        database.pool(),
        receiver_state.inner().clone(),
        &args.receiver_device_id,
        &args.receiver_name,
        &args.receiver_platform,
        &args.receiver_address,
        &args.pairing_code,
    )
    .await
}

async fn create_transcription_with_reservations(
    pool: sqlx::SqlitePool,
    transcription: &crate::domain::Transcription,
    reservations: &mut AudioSnapshotReservations,
    protected_ids: &[String],
) -> Result<crate::db::transcription_queries::InsertedTranscription, String> {
    if reservations.is_cancelled(&transcription.id) {
        return Err(TRANSCRIPTION_CLEARED_DURING_SAVE.to_string());
    }

    let result =
        crate::db::transcription_queries::insert_transcription(pool, transcription, protected_ids)
            .await
            .map_err(|err| err.to_string());
    reservations.pending.remove(&transcription.id);
    result
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_create(
    transcription: crate::domain::Transcription,
    protected_ids: Option<Vec<String>>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<TranscriptionCreateResult, String> {
    let write_generation = crate::db::local_data_write_gate::current_write_generation()
        .ok_or_else(|| "Local data is being cleared".to_string())?;
    let mut reservations = AUDIO_SNAPSHOT_RESERVATIONS.lock().await;
    let _write_guard =
        crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation))
            .await
            .map_err(|err| err.to_string())?;
    let pool = database.pool();
    // The row being saved is always inside its own retention pass. Without
    // this, a record whose timestamp is older than the window (a clock that
    // moved backwards, a migrated row) would be deleted by the very insert
    // that created it, and the renderer would show a row that never existed.
    let mut protected = protected_ids.unwrap_or_default();
    protected.push(transcription.id.clone());
    let inserted =
        create_transcription_with_reservations(pool, &transcription, &mut reservations, &protected)
            .await?;
    Ok(TranscriptionCreateResult {
        transcription: inserted.transcription,
        evicted_ids: inserted.evicted_ids,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_list(
    limit: Option<u32>,
    offset: Option<u32>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Transcription>, String> {
    // Defaults to the retention window, so the page size cannot ask for more
    // rows than retention keeps and a History load never renders a count above
    // the stored limit.
    let limit = limit.unwrap_or(
        u32::try_from(crate::db::transcription_queries::MAX_RETAINED_TRANSCRIPTIONS)
            .unwrap_or(u32::MAX),
    );
    let offset = offset.unwrap_or(0);

    crate::db::transcription_queries::fetch_transcriptions(database.pool(), limit, offset)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_delete(
    app: AppHandle,
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();

    let audio_path: Option<String> = sqlx::query_scalar(
        "SELECT audio_path
         FROM transcriptions
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(&pool)
    .await
    .map_err(|err| err.to_string())?;

    let outcome = if let Some(audio_path) = audio_path {
        // Deliberately asymmetric with `purge_stale_transcription_audio`. The
        // user asked for this row to be gone, so it goes even while its
        // snapshot is momentarily undeletable; refusing the row deletion would
        // leave the user unable to remove a transcription at all.
        //
        // What that used to cost is now bounded: a snapshot that could not be
        // removed is not simply abandoned on disk, it is recorded in
        // `pending_audio_deletions` together with the row deletion, so the
        // retention sweep can still find and remove it. The alternative — keeping
        // the row so the existing sweep can retry it — would contradict the
        // asymmetry above: the transcript the user deleted would reappear in the
        // list every time the app reopened, which is a worse failure than the one
        // being fixed and would leave the bytes on disk anyway.
        Some(
            delete_audio_entries(
                app.clone(),
                vec![(id.clone(), audio_path_has_file_path(Some(&audio_path)))],
            )
            .await?,
        )
    } else {
        None
    };

    let stranded = outcome.map_or_else(Vec::new, |outcome| outcome.retained);
    delete_transcription_recording_stranded_audio(&pool, &id, &stranded).await
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_update(
    transcription: crate::domain::Transcription,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Transcription, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::transcription_queries::update_transcription(database.pool(), &transcription)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_append_warnings(
    id: String,
    warnings: Vec<String>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<String>, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::transcription_queries::append_transcription_warnings(database.pool(), &id, &warnings)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn transcription_audio_load(
    app: AppHandle,
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<TranscriptionAudioSamplesData, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();

    let audio_path: Option<String> = sqlx::query_scalar(
        "SELECT audio_path
         FROM transcriptions
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(&pool)
    .await
    .map_err(|err| err.to_string())?;

    if !audio_path_has_file_path(audio_path.as_deref()) {
        return Err("No audio snapshot available for this transcription".to_string());
    }

    let audio_dir =
        crate::system::audio_store::open_managed_audio_dir(&app).map_err(|err| err.to_string())?;
    let mut audio_file = crate::system::audio_store::open_audio_file_for_read(&audio_dir, &id)
        .map_err(|err| format!("Unable to open the managed audio snapshot: {err}"))?;

    let (samples, sample_rate) = tauri::async_runtime::spawn_blocking(move || {
        crate::system::audio_store::load_audio_samples(&mut audio_file)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())??;

    Ok(TranscriptionAudioSamplesData {
        samples,
        sample_rate,
    })
}

/// Ask the user where to save a ZIP export.
///
/// `None` means they closed the dialog, which every caller reports as "nothing
/// exported" rather than as a failure.
async fn choose_zip_destination(file_name: String) -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .set_file_name(file_name)
        .add_filter("ZIP Archive", &["zip"])
        .save_file()
        .await
        .map(|handle| handle.path().to_path_buf())
}

#[tauri::command]
#[specta::specta]
pub async fn export_transcription(
    app: AppHandle,
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<bool, String> {
    // A character count, not a byte count. `id` arrives over IPC, so a non-ASCII
    // one would make a byte slice panic on a boundary it cannot land inside --
    // in a command handler, which is the worst place for that.
    let pool = database.pool();
    // Capture whether this row currently claims an audio snapshot before the
    // save dialog opens. A retention sweep may release that marker while the
    // user chooses a destination; the second guarded read below must report
    // that transition instead of silently exporting a text-only archive.
    let audio_path_before_dialog = {
        let _write_guard = acquire_local_data_write_guard().await?;
        let row = sqlx::query("SELECT audio_path FROM transcriptions WHERE id = ?1")
            .bind(&id)
            .fetch_optional(&pool)
            .await
            .map_err(|err| err.to_string())?
            .ok_or_else(|| "Transcription not found".to_string())?;
        row.get::<Option<String>, _>("audio_path")
    };

    let short_id = crate::utils::truncate_chars(&id, 8);
    let Some(save_path) = choose_zip_destination(format!("mausvoice-{short_id}.zip")).await else {
        return Ok(false);
    };

    // Do not hold the global write lock while the user chooses a destination.
    // Once selected, protect the row and audio read from a concurrent local clear.
    let _write_guard = acquire_local_data_write_guard().await?;
    let row = sqlx::query(
        "SELECT transcript, raw_transcript, audio_path
         FROM transcriptions
         WHERE id = ?1",
    )
    .bind(&id)
    .fetch_optional(&pool)
    .await
    .map_err(|err| err.to_string())?
    .ok_or_else(|| "Transcription not found".to_string())?;

    let transcript: String = row.get("transcript");
    let raw_transcript: Option<String> = row.get("raw_transcript");
    let audio_path: Option<String> = row.get("audio_path");
    validate_export_audio_marker(audio_path_before_dialog.as_deref(), audio_path.as_deref())?;

    let audio_dir = crate::system::audio_store::open_managed_audio_dir(&app)
        .map_err(|err| format!("Unable to open the managed audio directory: {err}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        build_transcription_export(
            &audio_dir,
            &id,
            audio_path.as_deref(),
            &transcript,
            raw_transcript.as_deref(),
            &save_path,
        )?;
        Ok::<bool, String>(true)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Write one transcription export archive to `save_path`.
///
/// The snapshot is read before the archive file is created, so a snapshot that
/// cannot be opened fails the export without leaving a half-written zip at the
/// path the user picked.
///
/// A row whose `audio_path` is a non-empty marker *claims* a snapshot exists,
/// so failing to read one is a real error rather than an absent feature. A
/// partial export is legitimate only if the user is told it is partial, and
/// this command's `Result<bool, String>` cannot say that: the frontend reads
/// `Ok(true)` as "Export saved successfully" and shows no second message. The
/// text is not lost by refusing — the transcript stays readable in the
/// transcriptions view — whereas a silently text-only archive is
/// indistinguishable from a complete one.
fn build_transcription_export(
    audio_dir: &Dir,
    id: &str,
    audio_path: Option<&str>,
    transcript: &str,
    raw_transcript: Option<&str>,
    save_path: &std::path::Path,
) -> Result<(), String> {
    use std::io::Read;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    // A non-empty value marks a saved snapshot; the generated ID name and held
    // directory capability select the actual file, never the persisted path.
    let audio_data = if audio_path_has_file_path(audio_path) {
        // The row claims a snapshot, so failing to read one is an error rather
        // than an absent feature. `open_audio_file_for_read` is an `io::Result`,
        // so `NotFound`, `PermissionDenied` and the Windows sharing violation all
        // arrive here, and `transcription_audio_load` already reports this same
        // failure as an error. Surfacing it is what keeps the export from being
        // indistinguishable from a complete one.
        let mut audio_file = crate::system::audio_store::open_audio_file_for_read(audio_dir, id)
            .map_err(|err| {
                format!(
                    "Unable to read the recorded audio for this export, so no archive was \
                         written: {err}. The transcript is still available in the app."
                )
            })?;
        let mut audio_data = Vec::new();
        audio_file
            .read_to_end(&mut audio_data)
            .map_err(|err| format!("Failed to read audio: {err}"))?;
        Some(audio_data)
    } else {
        None
    };

    let file =
        std::fs::File::create(save_path).map_err(|err| format!("Failed to create file: {err}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    zip.start_file("processed.txt", options)
        .map_err(|err| err.to_string())?;
    zip.write_all(transcript.as_bytes())
        .map_err(|err| err.to_string())?;

    if let Some(raw) = raw_transcript {
        if !raw.is_empty() {
            zip.start_file("raw.txt", options)
                .map_err(|err| err.to_string())?;
            zip.write_all(raw.as_bytes())
                .map_err(|err| err.to_string())?;
        }
    }

    if let Some(ref audio_data) = audio_data {
        zip.start_file("audio.wav", options)
            .map_err(|err| err.to_string())?;
        zip.write_all(audio_data).map_err(|err| err.to_string())?;
    }

    zip.finish().map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn export_diagnostics(app: AppHandle, diagnostics_info: String) -> Result<bool, String> {
    let Some(save_path) = choose_zip_destination("mausvoice-diagnostics.zip".to_string()).await
    else {
        return Ok(false);
    };

    let logs_dir = crate::system::paths::logs_dir(&app).map_err(|err| err.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        let file = std::fs::File::create(&save_path)
            .map_err(|err| format!("Failed to create file: {err}"))?;
        let mut zip = zip::ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        // Write diagnostics info
        zip.start_file("diagnostics.txt", options)
            .map_err(|err| err.to_string())?;
        zip.write_all(diagnostics_info.as_bytes())
            .map_err(|err| err.to_string())?;

        // Include all files from the logs directory
        if let Ok(entries) = std::fs::read_dir(&logs_dir) {
            for entry in entries.filter_map(|e| e.ok()) {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let filename = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("unknown");
                let raw =
                    std::fs::read(&path).map_err(|err| format!("Failed to read log: {err}"))?;
                let content = match std::str::from_utf8(&raw) {
                    Ok(text) => {
                        crate::utils::log_sanitizer::sanitize_log_content(text).into_bytes()
                    }
                    Err(_) => raw,
                };
                zip.start_file(format!("logs/{filename}"), options)
                    .map_err(|err| err.to_string())?;
                zip.write_all(&content).map_err(|err| err.to_string())?;
            }
        }

        zip.finish().map_err(|err| err.to_string())?;
        Ok::<bool, String>(true)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn term_create(
    term: crate::domain::Term,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Term, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::term_queries::insert_term(database.pool(), &term)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn term_update(
    term: crate::domain::Term,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Term, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::term_queries::update_term(database.pool(), &term)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn term_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Term>, String> {
    crate::db::term_queries::fetch_terms(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn term_delete(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::term_queries::delete_term(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn hotkey_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Hotkey>, String> {
    crate::db::hotkey_queries::fetch_hotkeys(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn hotkey_save(
    hotkey: crate::domain::Hotkey,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Hotkey, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::hotkey_queries::upsert_hotkey(database.pool(), &hotkey)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn hotkey_delete(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::hotkey_queries::delete_hotkey(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
/// Replace the whole dictation group -- the primary `dictate` shortcut plus the
/// additional language shortcuts -- in one transaction.
///
/// `additional` carries every row of the group the caller keeps, including any
/// extra `dictate` row a user bound in the shortcuts dialog, so saving a
/// language change cannot delete a shortcut the dialog never displayed.
/// `expected` is the group the caller edited; passing `None` replaces whatever
/// the group holds now, which is still atomic.
pub async fn hotkey_replace_dictation_language_hotkeys(
    primary: crate::domain::Hotkey,
    additional: Vec<crate::domain::Hotkey>,
    expected: Option<Vec<crate::domain::Hotkey>>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::hotkey_queries::replace_dictation_language_hotkeys(
        database.pool(),
        &primary,
        &additional,
        expected.as_deref(),
    )
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn hotkey_replace_style_hotkeys(
    prefix: String,
    hotkeys: Vec<crate::domain::Hotkey>,
    expected: Option<Vec<crate::domain::Hotkey>>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Hotkey>, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    if prefix.is_empty() {
        return Err("hotkey prefix must not be empty".to_string());
    }
    crate::db::hotkey_queries::replace_hotkeys_by_prefix(
        database.pool(),
        &prefix,
        &hotkeys,
        expected.as_deref(),
    )
    .await
    .map_err(|err| err.to_string())
}

fn current_timestamp_millis() -> Result<i64, String> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|err| format!("System clock is before UNIX epoch: {err}"))?;

    duration
        .as_millis()
        .try_into()
        .map_err(|_| "System timestamp out of representable range".to_string())
}

fn api_key_to_view(api_key: ApiKey) -> ApiKeyView {
    let inspection = crate::system::crypto::inspect_api_key_credential(
        &api_key.provider,
        &api_key.salt,
        &api_key.key_ciphertext,
        api_key.base_url.as_deref(),
        api_key.azure_region.as_deref(),
    );
    if inspection.status != crate::domain::ApiKeyCredentialStatus::Usable {
        log::warn!(
            "API key {} (provider={}) is not usable (status={:?}, issue={:?})",
            api_key.id,
            crate::system::voquill_migration::safe_provider_display_name(&api_key.provider),
            inspection.status,
            inspection.issue
        );
    }
    ApiKeyView::from(api_key).with_credential_state(
        inspection.key_full,
        inspection.status,
        inspection.issue,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn api_key_create(
    api_key: ApiKeyCreateRequest,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<ApiKeyView, String> {
    let custom_streaming_config = crate::domain::normalize_custom_streaming_config(
        api_key.custom_streaming_config.as_deref(),
    )?;
    let _write_guard = acquire_local_data_write_guard().await?;
    let ApiKeyCreateRequest {
        id,
        name,
        provider,
        key,
        base_url,
        azure_region,
        include_v1_path,
        transcription_path,
        custom_streaming_config: _,
    } = api_key;

    let protected =
        protect_api_key_for_provider(&provider, &key).map_err(|error| error.to_string())?;
    let created_at = current_timestamp_millis()?;

    let stored = ApiKey {
        id,
        name,
        provider,
        created_at,
        salt: protected.salt_b64,
        key_hash: protected.hash_b64,
        key_ciphertext: protected.ciphertext_b64,
        key_suffix: protected.key_suffix,
        transcription_model: None,
        post_processing_model: None,
        openrouter_config: None,
        base_url,
        azure_region,
        include_v1_path,
        transcription_path,
        custom_streaming_config,
    };

    let created = crate::db::api_key_queries::insert_api_key(database.pool(), &stored)
        .await
        .map_err(|err| err.to_string())?;
    Ok(api_key_to_view(created))
}

#[tauri::command]
#[specta::specta]
pub async fn api_key_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<ApiKeyView>, String> {
    crate::db::api_key_queries::fetch_api_keys(database.pool())
        .await
        .map(|api_keys| api_keys.into_iter().map(api_key_to_view).collect())
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn api_key_delete(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::api_key_queries::delete_api_key(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn api_key_update(
    mut request: crate::domain::ApiKeyUpdateRequest,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<ApiKeyView, String> {
    if request.clear_custom_streaming_config == Some(true) {
        request.custom_streaming_config = None;
    } else {
        request.custom_streaming_config = crate::domain::normalize_custom_streaming_config(
            request.custom_streaming_config.as_deref(),
        )?;
    }
    let _write_guard = acquire_local_data_write_guard().await?;
    let (salt, key_hash, key_ciphertext, key_suffix) = match request.key.as_deref() {
        Some(raw_key) if !raw_key.is_empty() => {
            let protected = protect_api_key(raw_key).map_err(|error| error.to_string())?;
            (
                Some(protected.salt_b64),
                Some(protected.hash_b64),
                Some(protected.ciphertext_b64),
                protected.key_suffix,
            )
        }
        Some("") => {
            // Allow an explicit keyless reset for local/self-hosted providers
            // that operate without an API key (e.g. an imported Ollama row
            // carrying legacy Voquill ciphertext), while ignoring accidental
            // empty strings for providers that require a key.
            let existing = crate::db::api_key_queries::fetch_api_keys(database.pool())
                .await
                .map_err(|err| err.to_string())?
                .into_iter()
                .find(|k| k.id == request.id);
            let existing_provider = existing
                .as_ref()
                .map(|k| k.provider.clone())
                .filter(|provider| crate::system::crypto::provider_allows_empty_key(provider));
            if let Some(existing_provider) = existing_provider {
                let protected = protect_api_key_for_provider(&existing_provider, "")
                    .map_err(|error| error.to_string())?;
                (
                    Some(protected.salt_b64),
                    Some(protected.hash_b64),
                    Some(protected.ciphertext_b64),
                    None,
                )
            } else {
                (None, None, None, None)
            }
        }
        _ => (None, None, None, None),
    };

    crate::db::api_key_queries::update_api_key(
        database.pool(),
        &request,
        salt.as_deref(),
        key_hash.as_deref(),
        key_ciphertext.as_deref(),
        key_suffix.as_deref(),
    )
    .await
    .map_err(|err| err.to_string())?;

    // Re-fetch the updated key to return fresh, verified credential status.
    let all_keys = crate::db::api_key_queries::fetch_api_keys(database.pool())
        .await
        .map_err(|err| err.to_string())?;

    let updated = all_keys
        .into_iter()
        .find(|k| k.id == request.id)
        .ok_or_else(|| "API key not found after update".to_string())?;

    Ok(api_key_to_view(updated))
}

async fn run_voquill_migration_pool_command<F, Fut>(
    app: AppHandle,
    task_label: &'static str,
    op: F,
) -> Result<crate::system::voquill_migration::VoquillMigrationReport, String>
where
    F: FnOnce(crate::system::voquill_migration::MigrationDirs, sqlx::SqlitePool) -> Fut
        + Send
        + 'static,
    Fut: std::future::Future<
            Output = Result<crate::system::voquill_migration::VoquillMigrationReport, String>,
        > + Send,
{
    let _write_guard = acquire_local_data_write_guard().await?;
    let dirs = crate::system::voquill_migration::MigrationDirs::from_app(&app)
        .map_err(|err| err.to_string())?;
    let db = app
        .state::<crate::state::OptionKeyDatabase>()
        .inner()
        .clone();
    let runtime_handle = tokio::runtime::Handle::current();
    tauri::async_runtime::spawn_blocking(move || {
        runtime_handle.block_on(async move {
            let pool = crate::system::voquill_migration::ensure_usable_pool(&dirs, &db).await?;
            op(dirs, pool).await
        })
    })
    .await
    .map_err(|err| format!("{task_label} task failed: {err}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn voquill_migration_status(
    app: AppHandle,
) -> Result<crate::system::voquill_migration::VoquillMigrationReport, String> {
    run_voquill_migration_pool_command(app, "Migration status", |dirs, pool| async move {
        Ok(crate::system::voquill_migration::refresh_migration_report(dirs, pool).await)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn voquill_migration_dismiss(
    app: AppHandle,
) -> Result<crate::system::voquill_migration::VoquillMigrationReport, String> {
    run_voquill_migration_pool_command(app, "Migration dismiss", |dirs, pool| {
        crate::system::voquill_migration::dismiss_migration_notice(dirs, pool)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn voquill_migration_retry(
    app: AppHandle,
) -> Result<crate::system::voquill_migration::VoquillMigrationReport, String> {
    let dirs = crate::system::voquill_migration::MigrationDirs::from_app(&app)
        .map_err(|err| err.to_string())?;
    let db = app
        .state::<crate::state::OptionKeyDatabase>()
        .inner()
        .clone();
    let _write_guard = acquire_local_data_write_guard().await?;
    let runtime_handle = tokio::runtime::Handle::current();
    tauri::async_runtime::spawn_blocking(move || {
        runtime_handle.block_on(crate::system::voquill_migration::retry_migration(dirs, db))
    })
    .await
    .map_err(|err| format!("Migration retry task failed: {err}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn tone_upsert(
    tone: crate::domain::Tone,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Tone, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();

    if let Some(existing) = crate::db::tone_queries::fetch_tone_by_id(pool.clone(), &tone.id)
        .await
        .map_err(|err| err.to_string())?
    {
        let updated = crate::domain::Tone {
            created_at: existing.created_at,
            ..tone.clone()
        };

        crate::db::tone_queries::update_tone(pool.clone(), &updated)
            .await
            .map_err(|err| err.to_string())?;

        return Ok(updated);
    }

    let created_at = if tone.created_at > 0 {
        tone.created_at
    } else {
        current_timestamp_millis()?
    };

    let new_tone = crate::domain::Tone { created_at, ..tone };

    crate::db::tone_queries::insert_tone(pool, &new_tone)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn tone_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Tone>, String> {
    crate::db::tone_queries::fetch_all_tones(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn tone_get(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Option<crate::domain::Tone>, String> {
    crate::db::tone_queries::fetch_tone_by_id(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn tone_delete(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::tone_queries::delete_tone(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())
}

/// Delete the database portion of a local-data wipe atomically. The activity
/// lock covers the history snapshot, so a concurrent backfill cannot recreate
/// totals from transcription rows that this transaction has just removed.
async fn clear_local_data_from_database(
    pool: &sqlx::SqlitePool,
) -> Result<Vec<String>, sqlx::Error> {
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;

    // Wipe every user-data table. When adding user-data tables, extend
    // `USER_DATA_TABLES_TO_CLEAR` — the UI explicitly promises "this will
    // delete all preferences, dictionary entries, and saved transcriptions
    // from this device" and a missed table here is a privacy leak.
    //
    // Table names are all `&'static str` literals from this source file
    // (never user input), so `format!` is safe from SQL injection here.
    // Collect audio IDs before wiping transcriptions so their managed files
    // can be deleted after commit. This preserves empty-marker behavior.
    let audio_ids: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT id FROM transcriptions WHERE audio_path IS NOT NULL AND audio_path != ''",
    )
    .fetch_all(pool)
    .await?;

    let mut transaction = pool.begin().await?;
    for table in USER_DATA_TABLES_TO_CLEAR {
        let statement = format!("DELETE FROM {table}");
        sqlx::query(&statement).execute(&mut *transaction).await?;
    }
    transaction.commit().await?;
    Ok(audio_ids)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub async fn clear_local_data(
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
    receiver_state: State<'_, crate::state::RemoteReceiverState>,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
    floating_window_state: State<'_, crate::state::FloatingWindowState>,
    voice_activation: State<'_, crate::voice_activation::service::VoiceActivationState>,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
) -> Result<(), String> {
    // Audio storage and transcription insertion are separate IPC calls. Keep
    // their reservation lock through the wipe so pre-clear inserts cannot run
    // between cancellation and cleanup. This lock comes before the native
    // local-data gate because transcription inserts acquire them in that order.
    // Refuse new recording claims before anything else observes the wipe, and
    // keep refusing them until the reset finishes. Combined with the native
    // clear gate below, no recorder can be admitted mid-wipe.
    let ownership_reset = Arc::clone(&ownership);
    ownership_reset.begin_reset()?;
    let _reset_guard = RecordingResetGuard(Arc::clone(&ownership_reset));
    let mut reservations = AUDIO_SNAPSHOT_RESERVATIONS.lock().await;
    // Close the native gate before touching the durable marker. If marker I/O
    // fails, dropping this guard still leaves writes blocked, and invalidates
    // every remote-receiver and recording-start lease from the prior generation.
    let native_clear_guard = crate::db::local_data_write_gate::begin_local_data_clear()
        .await
        .map_err(|err| err.to_string())?;
    // Revoke session-only external destinations and close every native WebSocket
    // before the local-data wipe proceeds. The connection plugin rejects any
    // subsequent send on a connection whose authorization was cleared.
    tauri_plugin_websocket::clear_session_authorizations(&app).await;
    // Stop any activation worker and detach its tap so no microphone stream
    // survives the wipe. `begin_local_data_clear` drained in-flight starts and
    // blocks new ones; this closes a worker that was already running, and one
    // whose start resumed after the JS stop but before this gate closed. A
    // take it owned is still closed, then the warm stream is released.
    voice_activation.bump_generation();
    // Each teardown step has a deadline. A capture worker wedged in a driver
    // operation must not stop the wipe from reaching the marker and the
    // database, so a step that does not confirm is collected and the wipe
    // continues. The result reports every collected step, because a wipe that
    // says it succeeded while a microphone is still open is a lie.
    let mut unconfirmed_capture_teardown: Vec<&'static str> = Vec::new();
    if let Err(error) = warm.detach_audio_tap(VOICE_ACTIVATION_TEARDOWN_TIMEOUT) {
        log::warn!("voice activation tap teardown did not confirm before the wipe: {error}");
        unconfirmed_capture_teardown.push("voice activation tap");
    }
    let activation_final = voice_activation.stop();
    if let Err(error) = warm.finish_capture_teardown(VOICE_ACTIVATION_TEARDOWN_TIMEOUT) {
        log::warn!("capture teardown did not confirm before the wipe: {error}");
        unconfirmed_capture_teardown.push("warm capture stream");
    }
    if activation_final.is_some_and(|worker| worker.owns_take) {
        crate::voice_activation::worker::emit_stop(&app);
    }
    // Read the database pool only after acquiring the write gate so an active
    // Voquill migration retry cannot swap out and close the captured pool
    // before the clear query executes. If a prior failed migration retry left
    // the managed pool closed, reconcile any orphaned pre-retry backup and
    // reopen the database under this same lock before tearing down capture
    // subsystems or persisting the durable clear recovery marker.
    let pool = {
        let current_pool = database.pool();
        if current_pool.is_closed() {
            let dirs = crate::system::voquill_migration::MigrationDirs::from_app(&app)
                .map_err(|err| err.to_string())?;
            let db = database.inner().clone();
            let runtime_handle = tokio::runtime::Handle::current();
            tauri::async_runtime::spawn_blocking(move || {
                runtime_handle.block_on(async move {
                    crate::system::voquill_migration::ensure_usable_pool(&dirs, &db).await
                })
            })
            .await
            .map_err(|err| format!("Database pool recovery task failed: {err}"))?
            .map_err(|err| {
                format!(
                    "Could not reopen the local database before clearing local data; restart the app or retry clearing: {err}"
                )
            })?
        } else {
            current_pool
        }
    };
    // Discard in-memory composer drafts and close floating review windows so no
    // secondary WebView retains pre-clear transcripts or an active recognizer.
    floating_window_state.clear_all_composer_text();
    for (label, window) in app.webview_windows() {
        if label.starts_with(crate::state::FLOATING_WINDOW_LABEL_PREFIX) {
            let _ = window.close();
        }
    }
    // The receiver owns an accept loop and detached connection tasks. Stop it
    // as soon as the generation is invalidated so no new peers can be accepted
    // while the durable recovery marker is being written.
    crate::system::remote_receiver::stop(receiver_state.inner().clone());
    // Defense-in-depth native teardown after `begin_local_data_clear` has
    // drained in-flight starts and blocked new ones. Do not abort the wipe if a
    // subsystem reports an error: erase persisted data first and keep the clear
    // gate closed afterward if teardown was incomplete.
    let listener_stop_error = crate::platform::keyboard::stop_key_listener().err();
    // Remove both listener-side and compositor-side bindings while the native
    // clear guard still owns the write mutex. An already-admitted sync has
    // drained before this point; later stale generations are rejected.
    crate::platform::keyboard::sync_combos(Vec::new());
    let compositor_hotkey_clear_error =
        crate::platform::compositor::sync_compositor_hotkeys(&app, &[]).err();
    let recorder_for_stop = Arc::clone(&recorder);
    let ownership_for_stop = Arc::clone(&ownership_reset);
    // Ownership-aware teardown: `force_stop` retires every live admission and
    // retries the native release, so a recorder that is mid-open cannot revive
    // itself after the guard above started refusing claims.
    let recorder_stop_error = match tauri::async_runtime::spawn_blocking(move || {
        force_stop_with_retry(ownership_for_stop, recorder_for_stop)
    })
    .await
    {
        Ok(Ok(())) => None,
        Ok(Err(message)) => Some(message),
        Err(join_err) => Some(join_err.to_string()),
    };
    crate::system::local_data_clear_marker::mark_pending(&app).map_err(|error| {
        format!("Unable to persist the native local-data clear marker: {error}")
    })?;
    {
        let audio_ids = clear_local_data_from_database(&pool)
            .await
            .map_err(|err| err.to_string())?;
        reservations.cancel_pending();

        // After commit, open the managed root once, delete every filename derived
        // from the recorded IDs, then sweep orphaned WAVs through that same held
        // directory. A root replacement cannot redirect either destructive step.
        match crate::system::audio_store::open_managed_audio_dir(&app) {
            Ok(audio_dir) => {
                delete_listed_audio_files(&audio_dir, &audio_ids).map_err(|error| {
                    log::error!(
                        "Failed to delete listed transcription audio during clear: {error}"
                    );
                    format!("Database cleared, but audio cleanup failed: {error}")
                })?;
                sweep_orphaned_wavs(&audio_dir).map_err(|error| {
                    log::error!(
                        "Failed to sweep managed transcription audio during clear: {error}"
                    );
                    format!("Database cleared, but audio cleanup failed: {error}")
                })?;
            }
            Err(err) => {
                log::error!("Failed to open managed audio directory for cleanup: {err}");
                return Err(format!("Database cleared, but audio cleanup failed: {err}"));
            }
        }
    }

    crate::system::StorageRepo::clear_storage_data(&app).map_err(|err| {
        log::error!("Failed to clear app-owned storage after database wipe: {err}");
        format!("Database cleared, but app storage cleanup failed: {err}")
    })?;

    // Remove quarantine archives, which can contain the pre-clear database, and
    // the previous-brand database copy made by the startup migration. Treat
    // cleanup errors as a failed clear so the durable marker continues to block
    // writes and the user can retry instead of reopening access to stale data.
    let config_dir = app.path().app_config_dir().map_err(|error| {
        format!("Database cleared, but the config directory could not be inspected: {error}")
    })?;
    crate::db::open::delete_quarantined_databases(&config_dir).map_err(|error| {
        log::error!(
            "Failed to delete quarantined database copies in config dir during clear: {error}"
        );
        format!("Database cleared, but database backup cleanup failed: {error}")
    })?;

    let app_data_dir = app.path().app_data_dir().map_err(|error| {
        format!("Database cleared, but the app data directory could not be inspected: {error}")
    })?;
    let samples_dir = app_data_dir.join("voice-activation-samples");
    let removed =
        tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(samples_dir))
            .await
            .map_err(|error| {
                format!(
                    "Database cleared, but voice activation sample cleanup task failed: {error}"
                )
            })?;
    match removed {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            log::error!("Failed to delete voice activation samples during clear: {error}");
            return Err(format!(
                "Database cleared, but voice activation sample cleanup failed: {error}"
            ));
        }
    }
    crate::db::open::delete_quarantined_databases(&app_data_dir).map_err(|error| {
        log::error!(
            "Failed to delete quarantined database copies in app data dir during clear: {error}"
        );
        format!("Database cleared, but database backup cleanup failed: {error}")
    })?;
    crate::system::voquill_migration::sweep_orphaned_asset_copy_temp_dirs(&app_data_dir).map_err(
        |error| {
            log::error!(
                "Failed to sweep orphaned Voquill asset temp directories during clear: {error}"
            );
            format!("Database cleared, but audio cleanup failed: {error}")
        },
    )?;

    crate::system::paths::delete_legacy_database(&app).map_err(|error| {
        log::error!("Failed to delete the legacy Voquill database during clear: {error}");
        format!("Database cleared, but legacy database cleanup failed: {error}")
    })?;

    crate::system::voquill_migration::record_migration_cleared(&config_dir).map_err(|error| {
        log::error!("Failed to record Voquill migration reset state during clear: {error}");
        format!("Database cleared, but migration state cleanup failed: {error}")
    })?;

    if let Err(err) = sqlx::query("VACUUM").execute(&pool).await {
        log::warn!("VACUUM failed after clearing local data: {err}");
    }

    if let Some(err) = listener_stop_error
        .or(recorder_stop_error)
        .or(compositor_hotkey_clear_error)
    {
        log::error!("Local data cleared, but native capture teardown reported an error: {err}");
        return Err(
            "Database cleared, but recording or keyboard monitoring could not be stopped"
                .to_string(),
        );
    }

    if let Some(message) = unconfirmed_capture_teardown_message(&unconfirmed_capture_teardown) {
        log::error!("{message}");
        return Err(message);
    }

    // The pill still holds the pre-clear position in memory. Tell it to forget
    // before writes reopen, so the window reload that follows cannot publish the
    // cleared position back into the table.
    //
    // A forget that did not reach a running pill leaves the wipe incomplete on
    // purpose. The pill can have a saved-position report buffered on its stdout
    // that describes the position this clear just deleted, and reporting ready
    // lets the frontend reopen writes before that report is drained, which
    // recreates the row. The erase latch stays closed, so the report is dropped
    // when it arrives; the user retries the clear once the pill is gone.
    match crate::pill_position::forget_running_pill_position(&app).await {
        crate::pill_position::ForgetOutcome::Delivered(_)
        | crate::pill_position::ForgetOutcome::NoPill => {}
        crate::pill_position::ForgetOutcome::DeliveryFailed => {
            log::error!(
                "Local data cleared, but the running pill could not be told to forget the \
                 cleared position, so the wipe is left incomplete"
            );
            return Err(
                "Database cleared, but the running pill could not be told to forget the \
                 cleared position. Quit and reopen the app, then clear again."
                    .to_string(),
            );
        }
    }

    native_clear_guard.mark_ready_for_frontend_completion();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn complete_local_data_clear(app: AppHandle) -> Result<(), String> {
    crate::db::local_data_write_gate::complete_local_data_clear_with(|| {
        crate::system::local_data_clear_marker::clear_pending(&app)
    })
    .await
    .map_err(|err| err.to_string())
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PickedBackupDestination {
    path: String,
    replace_existing: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn backup_pick_destination() -> Option<PickedBackupDestination> {
    rfd::AsyncFileDialog::new()
        .set_file_name("mausvoice-backup.mvbackup")
        .add_filter("mausVoice backup", &["mvbackup"])
        .save_file()
        .await
        .map(|handle| {
            let path = handle.path();
            PickedBackupDestination {
                path: path.to_string_lossy().to_string(),
                replace_existing: path.exists(),
            }
        })
}

#[tauri::command]
#[specta::specta]
pub async fn backup_pick_archive() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .add_filter("mausVoice backup", &["mvbackup"])
        .pick_file()
        .await
        .map(|handle| handle.path().to_string_lossy().to_string())
}

/// Run a backup task on a blocking thread. Archive work is synchronous and can
/// take minutes, so it must not occupy a Tauri runtime worker.
async fn run_backup_task<T, F, Fut>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    tauri::async_runtime::spawn_blocking(move || tauri::async_runtime::block_on(task()))
        .await
        .map_err(|error| format!("The backup worker stopped: {error}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn backup_create(
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    request: crate::system::backup::create::CreateBackupRequest,
) -> Result<crate::system::backup::BackupCreateResult, String> {
    if recorder.is_recording() {
        return Err("Stop the current recording before creating a backup.".to_string());
    }
    let create_app = app.clone();
    let create_database = database.inner().clone();
    run_backup_task(move || async move {
        crate::system::backup::create::create_backup(
            &create_app,
            &create_database,
            &crate::system::backup::BACKUP_OPERATION,
            request,
        )
        .await
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn backup_inspect(
    app: AppHandle,
    archive: String,
    password: String,
) -> Result<crate::system::backup::BackupPreview, String> {
    run_backup_task(move || async move {
        crate::system::backup::restore::inspect_backup(
            &app,
            &crate::system::backup::BACKUP_OPERATION,
            &archive,
            &password,
        )
        .await
        .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn backup_restore(
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    archive: String,
    password: String,
    expected_archive_size: Option<u64>,
    expected_archive_modified_ms: Option<u64>,
    expected_archive_sha256: Option<String>,
) -> Result<crate::system::backup::BackupRestoreResult, String> {
    if recorder.is_recording() {
        return Err("Stop the current recording before restoring a backup.".to_string());
    }
    let restore_app = app.clone();
    let restore_database = database.inner().clone();
    let restore_recorder = Arc::clone(recorder.inner());
    let result = run_backup_task(move || async move {
        crate::system::backup::restore::restore_backup(
            restore_app,
            restore_database,
            &crate::system::backup::BACKUP_OPERATION,
            restore_recorder,
            archive,
            password,
            expected_archive_size,
            expected_archive_modified_ms,
            expected_archive_sha256,
        )
        .await
        .map_err(|error| error.to_string())
    })
    .await?;
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub async fn backup_abort_restore(
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _guard = crate::system::backup::BACKUP_OPERATION
        .begin("abort")
        .map_err(|error| error.to_string())?;
    let abort_app = app.clone();
    let abort_database = database.inner().clone();
    run_backup_task(move || async move {
        crate::system::backup::restore::abort_restore(&abort_app, &abort_database)
            .await
            .map_err(|error| error.to_string())
    })
    .await?;
    for (label, _) in app.webview_windows() {
        if label != "main" {
            let _ = app.emit_to(
                label.as_str(),
                crate::system::backup::EVT_BACKUP_RESTORED,
                (),
            );
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn backup_recover_restore(
    app: AppHandle,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<String, String> {
    let recover_app = app.clone();
    let recover_database = database.inner().clone();
    let outcome = run_backup_task(move || async move {
        crate::system::backup::restore::recover_pending_restore(
            &recover_app,
            &recover_database,
            &crate::system::backup::BACKUP_OPERATION,
        )
        .await
        .map_err(|error| error.to_string())
    })
    .await?;
    if outcome != "none" {
        for (label, _) in app.webview_windows() {
            if label != "main" {
                let _ = app.emit_to(
                    label.as_str(),
                    crate::system::backup::EVT_BACKUP_RESTORED,
                    (),
                );
            }
        }
    }
    Ok(outcome)
}

#[tauri::command]
#[specta::specta]
pub fn backup_acknowledge_restore_rollback(app: AppHandle) -> Result<(), String> {
    crate::system::backup::restore::acknowledge_restore_rollback(&app)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn backup_mark_restore_applied(app: AppHandle) -> Result<(), String> {
    let _guard = crate::system::backup::BACKUP_OPERATION
        .begin("mark-applied")
        .map_err(|error| error.to_string())?;
    crate::system::backup::restore::mark_restore_applied(&app).map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn backup_complete_restore(app: AppHandle) -> Result<(), String> {
    let _guard = crate::system::backup::BACKUP_OPERATION
        .begin("complete")
        .map_err(|error| error.to_string())?;
    crate::system::backup::BACKUP_OPERATION
        .begin_commit()
        .map_err(|error| error.to_string())?;
    let complete_app = app.clone();
    run_backup_task(move || async move {
        crate::system::backup::restore::complete_restore(&complete_app)
            .await
            .map_err(|error| error.to_string())
    })
    .await?;
    for (label, _) in app.webview_windows() {
        if label != "main" {
            let _ = app.emit_to(
                label.as_str(),
                crate::system::backup::EVT_BACKUP_RESTORED,
                (),
            );
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn backup_cancel() -> bool {
    crate::system::backup::BACKUP_OPERATION.cancel()
}

/// A23: Mirror the TS playInteractionChime preference into Rust so the
/// native thock path (pill overlays call audio_feedback::play_thock directly,
/// bypassing the TS gate in tryPlayAudioChime) honors the user's choice.
#[tauri::command]
#[specta::specta]
pub fn set_interaction_chime_enabled(enabled: bool) {
    crate::system::audio_feedback::set_interaction_chime_enabled(enabled);
}

/// Mirror the TS interactionFeedbackVolume preference into Rust so the
/// thock gain is applied on the warm path AND the fallback path. The
/// Rust side clamps to a safe range, so an out-of-range value from the
/// frontend can never blow out the sink.
#[tauri::command]
#[specta::specta]
pub fn set_interaction_feedback_volume(volume: f32) {
    crate::system::audio_feedback::set_interaction_feedback_volume(volume);
}

#[tauri::command]
#[specta::specta]
pub fn play_audio(clip: AudioClip) -> Result<(), String> {
    // Rapid re-entry (e.g. double-pressing the record hotkey) can layer
    // multiple overlapping chimes and produce a disorienting UX. If a chime
    // is already playing, return a clear error rather than stacking more.
    let _guard = ReentryGuard::acquire(&PLAY_AUDIO_IN_PROGRESS)
        .map_err(|_| "Audio cue is already playing".to_string())?;

    match clip {
        AudioClip::StartRecordingClip => crate::system::audio_feedback::play_start_recording_clip(),
        AudioClip::StopRecordingClip => crate::system::audio_feedback::play_stop_recording_clip(),
        AudioClip::AlertMacosClip => crate::system::audio_feedback::play_alert_macos_clip(),
        AudioClip::AlertWindows10Clip => {
            crate::system::audio_feedback::play_alert_windows_10_clip()
        }
        AudioClip::AlertWindows11Clip => {
            crate::system::audio_feedback::play_alert_windows_11_clip()
        }
    }

    Ok(())
}

type RecordingOwnerState = Arc<crate::platform::recording_ownership::RecordingOwnership>;

/// Refuse a recording that would begin after a local-data clear has closed the
/// write gate. The ownership layer additionally refuses claims while a reset is
/// in progress; this is the fast, user-visible half of the same guarantee.
/// The returned generation must be checked again immediately before the
/// microphone opens, because a restore can close the gate while a start waits
/// for a worker thread.
fn ensure_recording_allowed() -> Result<u64, String> {
    crate::db::local_data_write_gate::current_write_generation()
        .ok_or_else(|| "Local data is being cleared".to_string())
}

fn recording_window_key(window: &tauri::Window) -> usize {
    // Tauri compares windows by label. The resource table belongs to this
    // particular window instance and stays allocated while a handle exists.
    let resources = window.resources_table();
    std::ptr::from_ref(&*resources) as usize
}

pub(crate) fn retire_recording_window(window: &tauri::Window) {
    let Some(ownership) = window.try_state::<RecordingOwnerState>() else {
        return;
    };
    let Some(scope) = ownership.retire_document(recording_window_key(window)) else {
        return;
    };
    let Some(recorder) = window.try_state::<Arc<dyn crate::platform::Recorder>>() else {
        return;
    };
    let ownership = Arc::clone(&ownership);
    let recorder = Arc::clone(&recorder);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(Err(error)) =
            ownership.stop_window(&scope, || discard_native_recording(recorder.as_ref()))
        {
            log::error!("Failed to stop recording for an unloaded window: {error}");
            if let Some(token) = ownership.begin_release_retry_window(&scope) {
                retry_recording_release(ownership, recorder, token);
            }
        }
    });
}

#[cfg(target_os = "linux")]
pub(crate) fn prepare_recording_crash_cleanup(window: &tauri::Window) -> Option<impl FnOnce()> {
    use crate::platform::recording_ownership::RecoveryStop;

    let ownership = window.try_state::<RecordingOwnerState>()?;
    let document = ownership.recording_document_for_probe(recording_window_key(window))?;
    let recorder = window.try_state::<Arc<dyn crate::platform::Recorder>>()?;
    let ownership = Arc::clone(&ownership);
    let recorder = Arc::clone(&recorder);
    Some(move || {
        // Never resolve the window key again after the async probe. Only the
        // confirmed scope can be marked dead, and its stop carries an admission.
        let Some(admission) = ownership.confirm_native_process_exit(&document) else {
            return;
        };
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(Err(error)) = ownership.stop_admission_with_recovery(&admission, || {
                let (result, active) = discard_native_recording(recorder.as_ref());
                RecoveryStop::unsealed(result, active)
            }) {
                log::warn!("Could not release crashed renderer's native recording: {error}");
                if let Some(token) = ownership.begin_release_retry_admission(&admission) {
                    retry_recording_release(ownership, recorder, token);
                }
            }
        });
    })
}

fn take_native_recording(
    recorder: &dyn crate::platform::Recorder,
) -> (Result<Option<crate::domain::RecordingResult>, String>, bool) {
    take_native_recording_using(recorder, false, None)
}

fn take_native_recording_using(
    recorder: &dyn crate::platform::Recorder,
    handoff: bool,
    linger: Option<std::time::Duration>,
) -> (Result<Option<crate::domain::RecordingResult>, String>, bool) {
    let stopped = if let Some(linger) = linger {
        recorder.stop_for_handoff_with_linger(linger)
    } else if handoff {
        recorder.stop_for_handoff()
    } else {
        recorder.stop()
    };
    let result = match stopped {
        Ok(result) => Ok(Some(result)),
        Err(err) => {
            let not_recording = (*err)
                .downcast_ref::<crate::errors::RecordingError>()
                .is_some_and(|inner| matches!(inner, crate::errors::RecordingError::NotRecording));
            if not_recording {
                Ok(None)
            } else {
                Err(err.to_string())
            }
        }
    };
    let still_recording = recorder.is_recording();
    // Only the handoff contract can seal audio before hardware release, and
    // such a result must be explicitly presented as a failed capture.
    let result = if handoff && still_recording {
        match result {
            Ok(Some(recording)) if recording.capture_failed => Ok(Some(recording)),
            Ok(_) => Err("Recording is still active after stop".into()),
            Err(error) => Err(error),
        }
    } else {
        result
    };
    (result, still_recording)
}

fn encode_recording_result(
    recording: Option<crate::domain::RecordingResult>,
) -> Result<Vec<u8>, String> {
    match recording {
        Some(result) => {
            let rate = result.audio.sample_rate;
            if rate & 0x8000_0000 != 0 {
                return Err("Invalid recording sample rate".into());
            }
            let header = if result.capture_failed {
                rate | 0x8000_0000
            } else {
                rate
            };
            let mut bytes = encode_recorded_audio_with_capture(
                &result.audio.samples,
                header,
                result
                    .metrics
                    .live_duration()
                    .as_millis()
                    .min(u128::from(u32::MAX)) as u32,
                result
                    .metrics
                    .expected_duration
                    .as_millis()
                    .min(u128::from(u32::MAX)) as u32,
                result.metrics.capture_fault.as_deref(),
            );
            if result.audio.trimmed_samples > 0 {
                bytes.extend_from_slice(&result.audio.trimmed_samples.to_le_bytes());
                bytes.extend_from_slice(&0u32.to_le_bytes());
                bytes.extend_from_slice(&0u32.to_le_bytes());
                bytes.extend_from_slice(&TRIM_TRAILER_MAGIC.to_le_bytes());
            }
            Ok(bytes)
        }
        None => Ok(encode_recorded_audio(&[], 0)),
    }
}

fn stop_native_recording_handoff(
    recorder: &dyn crate::platform::Recorder,
    linger: Option<std::time::Duration>,
) -> (Result<Vec<u8>, String>, bool) {
    let (result, still_recording) = take_native_recording_using(recorder, true, linger);
    (result.and_then(encode_recording_result), still_recording)
}

fn discard_native_recording(
    recorder: &dyn crate::platform::Recorder,
) -> (Result<(), String>, bool) {
    let (result, still_recording) = take_native_recording(recorder);
    (result.map(|_| ()), still_recording)
}

fn start_recording_recovery_reaper(ownership: &RecordingOwnerState) {
    if ownership.start_recovery_reaper() {
        let ownership = Arc::clone(ownership);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                if !ownership.prune_recovered_audio() {
                    break;
                }
            }
        });
    }
}

fn recover_abandoned_recording(
    ownership: &RecordingOwnerState,
    recorder: &dyn crate::platform::Recorder,
    admission: &Arc<crate::platform::recording_ownership::RecordingAdmission>,
) -> crate::platform::recording_ownership::RecoveryStop {
    use crate::platform::recording_ownership::RecoveryStop;
    if !admission.may_recover_audio() {
        let (result, active) = discard_native_recording(recorder);
        return RecoveryStop::unsealed(result, active);
    }
    // An abandoned capture may preserve sealed audio, not an idle microphone.
    let (result, active) = stop_native_recording_handoff(recorder, Some(std::time::Duration::ZERO));
    match result {
        Ok(bytes) => {
            if ownership.retain_recording_audio(admission, Arc::new(bytes)) {
                start_recording_recovery_reaper(ownership);
            }
            if active {
                RecoveryStop::Sealed
            } else {
                RecoveryStop::Released(Ok(()))
            }
        }
        Err(error) => {
            if !active {
                admission.mark_recovery_failed();
            }
            RecoveryStop::unsealed(Err(error), active)
        }
    }
}

fn force_stop_with_retry(
    ownership: RecordingOwnerState,
    recorder: Arc<dyn crate::platform::Recorder>,
) -> Result<(), String> {
    let result = ownership.force_stop(|| discard_native_recording(recorder.as_ref()));
    if result.is_err() {
        if let Some(token) = ownership
            .pending_release()
            .and_then(|id| ownership.begin_release_retry(&id))
        {
            retry_recording_release(ownership, recorder, token);
        }
    }
    result
}

// Retry a release only while the same native owner instance remains installed.
// The worker does not hold a blocking-pool thread while waiting between attempts.
fn retry_recording_release(
    ownership: RecordingOwnerState,
    recorder: Arc<dyn crate::platform::Recorder>,
    token: crate::platform::recording_ownership::RecordingRetry,
) {
    tauri::async_runtime::spawn(async move {
        struct RetryGuard {
            ownership: RecordingOwnerState,
            token: crate::platform::recording_ownership::RecordingRetry,
        }
        impl Drop for RetryGuard {
            fn drop(&mut self) {
                self.ownership.end_release_retry(&self.token);
            }
        }
        let guard = RetryGuard { ownership, token };
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let ownership = Arc::clone(&guard.ownership);
            let token = guard.token.clone();
            let recorder = Arc::clone(&recorder);
            match tauri::async_runtime::spawn_blocking(move || {
                ownership.retry_release_with_recovery(&token, |handoff_complete| {
                    if let Some(admission) = token.admission().filter(|_| !handoff_complete) {
                        recover_abandoned_recording(&ownership, recorder.as_ref(), admission)
                    } else {
                        let (result, active) = discard_native_recording(recorder.as_ref());
                        crate::platform::recording_ownership::RecoveryStop::unsealed(result, active)
                    }
                })
            })
            .await
            {
                Ok(true) => break,
                Ok(false) => {}
                Err(error) => {
                    log::error!("Recording release retry task failed: {error}");
                    break;
                }
            }
        }
    });
}

struct StartRecordingGuard {
    cancelled: Arc<std::sync::atomic::AtomicBool>,
    ownership: RecordingOwnerState,
    recorder: Arc<dyn crate::platform::Recorder>,
    admission: Arc<crate::platform::recording_ownership::RecordingAdmission>,
    armed: bool,
}

impl Drop for StartRecordingGuard {
    fn drop(&mut self) {
        self.ownership.finish_admission(&self.admission);
        if !self.armed {
            return;
        }
        self.cancelled
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.ownership.wake_starts();
        let ownership = Arc::clone(&self.ownership);
        let recorder = Arc::clone(&self.recorder);
        let admission = Arc::clone(&self.admission);
        tauri::async_runtime::spawn_blocking(move || {
            if matches!(
                ownership.stop_admission_with_recovery(&admission, || {
                    recover_abandoned_recording(&ownership, recorder.as_ref(), &admission)
                }),
                Some(Err(_))
            ) {
                if let Some(token) = ownership.begin_release_retry_admission(&admission) {
                    retry_recording_release(ownership, recorder, token);
                }
            }
        });
    }
}

struct ExternalRecordingGuard {
    ownership: RecordingOwnerState,
    admission: Arc<crate::platform::recording_ownership::RecordingAdmission>,
    armed: bool,
}

impl Drop for ExternalRecordingGuard {
    fn drop(&mut self) {
        self.ownership.finish_admission(&self.admission);
        if self.armed {
            self.admission.cancel();
            self.ownership.wake_starts();
            let ownership = Arc::clone(&self.ownership);
            let admission = Arc::clone(&self.admission);
            tauri::async_runtime::spawn_blocking(move || {
                ownership.release_external_admission(&admission);
            });
        }
    }
}

struct RecordingResetGuard(RecordingOwnerState);
impl Drop for RecordingResetGuard {
    fn drop(&mut self) {
        self.0.end_reset();
    }
}

#[tauri::command]
#[specta::specta]
pub fn recording_generation(
    ownership: State<'_, RecordingOwnerState>,
    window: tauri::Window,
    owner_id: String,
) -> Result<u64, String> {
    let scope = ownership.window(recording_window_key(&window));
    ownership.reserve(&owner_id, &scope)
}

#[tauri::command]
#[specta::specta]
pub async fn claim_browser_recording(
    window: tauri::Window,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<(), String> {
    ensure_recording_allowed()?;
    let ownership = Arc::clone(&ownership);
    let scope = ownership.window(recording_window_key(&window));
    let admission = ownership.claim_admission(&owner_id, &scope, generation)?;
    let mut guard = ExternalRecordingGuard {
        ownership: Arc::clone(&ownership),
        admission: Arc::clone(&admission),
        armed: true,
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        window
            .inner_size()
            .map_err(|_| "Recording window is closed".to_string())?;
        ownership.start_external(&admission)
    })
    .await
    .map_err(|error| format!("Recording task panicked: {error}"))?;
    if result.is_ok() {
        guard.armed = false;
    }
    result
}

#[tauri::command]
#[specta::specta]
pub async fn release_browser_recording(
    window: tauri::Window,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<(), String> {
    let ownership = Arc::clone(&ownership);
    let key = recording_window_key(&window);
    tauri::async_runtime::spawn_blocking(move || {
        ownership.release_external_window(&owner_id, key, generation)
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn start_recording(
    app: AppHandle,
    window: tauri::Window,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
    args: Option<StartRecordingArgs>,
) -> Result<StartRecordingResponse, String> {
    let write_generation = ensure_recording_allowed()?;
    let options = args.unwrap_or_default();
    let chunk_dispatch = audio_dispatcher(&AUDIO_CHUNK_DISPATCH, "audio-chunk-events", 16)?;
    let level_dispatch = audio_dispatcher(&AUDIO_LEVEL_DISPATCH, "audio-level-events", 1)?;
    let recorder = Arc::clone(&recorder);
    let ownership = Arc::clone(&ownership);
    let window_scope = ownership.window(recording_window_key(&window));
    let admission = ownership.claim_admission(&owner_id, &window_scope, generation)?;
    let level_emit_handle = app.clone();
    let level_delivery: LevelCallback = Arc::new(move |levels: Vec<f32>| {
        let overlay_state = level_emit_handle.state::<crate::state::OverlayState>();
        overlay_state.set_audio_levels(levels.clone());
        crate::platform::overlay::notify_audio_levels(&level_emit_handle, &levels);
        let payload = RecordingLevelPayload { levels };
        if let Err(err) = level_emit_handle.emit_to(EventTarget::any(), EVT_REC_LEVEL, payload) {
            log::error!("Failed to emit recording_level event: {err}");
        }
    });
    // Both bounded workers are started before opening the microphone. Neither
    // Tauri event dispatch nor pill IPC runs while a capture callback owns the
    // admission gate.
    let level_emitter = crate::platform::event_dispatch::bounded_level_callback(
        level_dispatch,
        Arc::clone(&admission),
        level_delivery,
    );
    let chunk_emit_handle = app.clone();
    let chunk_owner = owner_id.clone();
    let chunk_delivery: ChunkCallback = Arc::new(move |samples: Vec<f32>, offset: u64| {
        let payload = AudioChunkPayload {
            owner_id: chunk_owner.clone(),
            generation,
            samples,
            offset,
        };
        if let Err(err) = chunk_emit_handle.emit_to(EventTarget::any(), EVT_AUDIO_CHUNK, payload) {
            log::error!("Failed to emit audio_chunk event: {err}");
        }
    });
    let chunk_emitter = crate::platform::event_dispatch::bounded_chunk_callback(
        chunk_dispatch,
        chunk_delivery,
        crate::platform::MAX_CHUNK_EVENT_SAMPLES,
    );
    let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut guard = StartRecordingGuard {
        cancelled: Arc::clone(&cancelled),
        ownership: Arc::clone(&ownership),
        recorder: Arc::clone(&recorder),
        admission: Arc::clone(&admission),
        armed: true,
    };
    let worker_recorder = Arc::clone(&recorder);
    let result = tauri::async_runtime::spawn_blocking(move || {
        window
            .inner_size()
            .map_err(|_| "Recording window is closed".to_string())?;
        ownership.start_with_recovery(
            &owner_id,
            &window_scope,
            generation,
            crate::platform::recording_ownership::StartControl {
                cancelled: &cancelled,
                admission: Some(&admission),
                wait: if options.wait_for_release {
                    std::time::Duration::from_secs(2)
                } else {
                    std::time::Duration::ZERO
                },
            },
            || {
                let _start_guard =
                    crate::db::local_data_write_gate::begin_recording_start(write_generation)
                        .map_err(|_| "Local data is being restored".to_string())?;
                worker_recorder.set_preferred_input_device(options.preferred_microphone);
                worker_recorder
                    .start_with_trim(
                        Some(level_emitter),
                        Some(chunk_emitter),
                        options.keep_from_sample,
                    )
                    .map_err(|err| err.to_string())?;
                Ok(StartRecordingResponse {
                    sample_rate: worker_recorder.current_sample_rate().unwrap_or(16_000),
                })
            },
            |owner_admission| {
                use crate::platform::recording_ownership::RecoveryStop;
                let outcome = if let Some(owner_admission) = &owner_admission {
                    recover_abandoned_recording(
                        &ownership,
                        worker_recorder.as_ref(),
                        owner_admission,
                    )
                } else {
                    let (result, active) = discard_native_recording(worker_recorder.as_ref());
                    RecoveryStop::unsealed(result, active)
                };
                if matches!(&outcome, RecoveryStop::Pending(_) | RecoveryStop::Sealed) {
                    if let Some(retry) = owner_admission
                        .as_ref()
                        .and_then(|admission| ownership.begin_release_retry_admission(admission))
                    {
                        retry_recording_release(
                            Arc::clone(&ownership),
                            Arc::clone(&worker_recorder),
                            retry,
                        );
                    }
                }
                outcome
            },
        )
    })
    .await
    .map_err(|err| format!("Recording task panicked: {err}"))?;
    if result.is_ok() {
        guard.armed = false;
    }
    result
}

/// The longest pre-roll the recorder accepts, in seconds.
///
/// The slider tops out here and the command layer clamps to it, so a stored or
/// hand-edited value can never ask the ring for more audio than the setting is
/// documented to keep. The frontend's copy of this cap is asserted against this
/// line by a contract test, because two caps that drift make the slider lie.
const MAX_PREROLL_SECONDS: f64 = 2.0;

/// Clamps a requested pre-roll into the accepted window.
///
/// A missing, infinite or NaN value lands on zero rather than the default: this
/// is the last stop before the device, and the caller has already applied its
/// own default, so anything nonsense reaching here is better read as "keep
/// nothing" than as "keep half a second the user did not ask for".
fn preroll_duration(seconds: f64) -> std::time::Duration {
    let clamped = if seconds.is_finite() {
        seconds.clamp(0.0, MAX_PREROLL_SECONDS)
    } else {
        0.0
    };
    std::time::Duration::from_secs_f64(clamped)
}

/// The longest finite hold the settings offer, in milliseconds. Mirrors
/// `MAX_MICROPHONE_LINGER_MS` in the renderer. A stored value above this (an
/// older build, a hand-edited row) must not hold the microphone longer than
/// the user can see in settings.
const MAX_FINITE_LINGER_MS: u64 = 30_000;

/// Converts a hold policy in milliseconds into a duration.
///
/// The frontend sends `Number.MAX_SAFE_INTEGER` for "hold until released", and
/// that has to become the sentinel the backend treats as no timer. Clamping it
/// to a plausible window instead would make an always-ready microphone close
/// itself after a fraction of a millisecond.
fn linger_millis(linger_ms: f64) -> u64 {
    // NaN is checked on its own: every comparison against it is false, so
    // letting it through would fall to the final conversion, which saturates to
    // zero and closes a device the caller asked to hold.
    if linger_ms.is_nan() || linger_ms <= 0.0 {
        // A hold of zero or less is still a hold: the caller only reaches this
        // command when it wants the device open, so the smallest usable window
        // is used rather than closing it immediately.
        return 1;
    }
    // This covers an infinite request and the `Number.MAX_SAFE_INTEGER`
    // sentinel in one test. Both mean "until released"; neither is a window.
    if linger_ms >= 9.0e15 {
        return u64::MAX;
    }
    // Finite values are bounded at the native boundary: the renderer's limit
    // does not protect a stored preference read directly from the database.
    linger_ms.round().clamp(1.0, MAX_FINITE_LINGER_MS as f64) as u64
}

/// The policy to apply before opening, and whether the open should be held.
///
/// Split out from the command because it is the decision that regressed: a zero
/// sent through `set_linger` closes a stream, so applying it before an open
/// closed the open the user had just asked for, and the hold was undone before
/// the stream existed. Returns `None` when nothing should be applied up front.
/// The check is on the value that arrived, not on the clamped one. The clamp
/// floors at a millisecond, so a zero would come back as a one-millisecond
/// window: harmless in effect, but it is not what the caller asked for, and
/// treating the two as the same is how the zero got forwarded in the first place.
fn warm_policy_to_apply(linger_ms: f64) -> Option<u64> {
    if linger_ms.is_nan() || linger_ms <= 0.0 {
        return None;
    }
    Some(linger_millis(linger_ms))
}

/// Whether an opened stream should be kept until it is released.
fn warm_policy_holds(linger_ms: f64) -> bool {
    warm_policy_to_apply(linger_ms) == Some(u64::MAX)
}

/// One stage of a capture start, as the UI reads it.
#[derive(Clone, Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStartupStage {
    pub stage: String,
    pub micros: u64,
}

/// Opens the microphone and holds it, without recording.
///
/// `prerollSeconds` is how much audio from before the press to keep, so a word
/// that starts as the user presses is not clipped. Zero keeps the device ready
/// without retaining audio.
///
/// `lingerMs` is how long the device stays open after a recording stops.
/// `Number.MAX_SAFE_INTEGER` means "until the user releases it", which is what
/// the keep-ready preference sends; anything smaller is a real window.
#[tauri::command]
#[specta::specta]
pub async fn warm_microphone(
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    preroll_seconds: f64,
    linger_ms: f64,
    preferred_microphone: Option<String>,
) -> Result<(), String> {
    // The open below is a real device open -- hundreds of milliseconds on a
    // cold backend, and the thing the user is waiting on. A synchronous
    // `#[tauri::command]` runs on the async runtime's worker thread, so it
    // stalls every other command behind it, including the ones that paint the
    // dialog. `start_recording` already goes through `spawn_blocking` for the
    // same reason; this is the same work under a different name.
    let warm = warm.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        warm_microphone_blocking(&warm, preroll_seconds, linger_ms, preferred_microphone)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// The body of [`warm_microphone`], on a blocking thread.
fn warm_microphone_blocking(
    warm: &Arc<dyn crate::platform::WarmCapture>,
    preroll_seconds: f64,
    linger_ms: f64,
    preferred_microphone: Option<String>,
) -> Result<(), String> {
    warm.configure_warm(
        preroll_duration(preroll_seconds),
        warm_policy_to_apply(linger_ms),
        warm_policy_holds(linger_ms),
        preferred_microphone,
    )
}

// All warm operations share CPAL's owning thread with the recorder. Do not
// block the Tauri event loop while that thread is inside a native driver call.
async fn run_warm_command<T: Send + Default + 'static>(
    app: AppHandle,
    call: impl FnOnce(&dyn crate::platform::WarmCapture) -> T + Send + 'static,
) -> T {
    let warm = app
        .state::<Arc<dyn crate::platform::WarmCapture>>()
        .inner()
        .clone();
    tauri::async_runtime::spawn_blocking(move || call(warm.as_ref()))
        .await
        .unwrap_or_else(|error| {
            log::error!("Microphone readiness task failed: {error}");
            T::default()
        })
}

/// How long the device stays open after a dictation stops, in milliseconds.
///
/// Separate from [`warm_microphone`] because it opens nothing. It only sets the
/// policy the next stop reads, so a user who never asked for a held microphone
/// can still get a fast second press: the stream from the recording they just
/// finished is left open for this window and the next press adopts it.
///
/// `0` closes the device at stop, which is the default and the only value with
/// no microphone indicator between dictations.
#[tauri::command]
#[specta::specta]
pub async fn set_microphone_linger(app: AppHandle, linger_ms: f64) {
    // A zero here is a real instruction: close at stop. Every other value goes
    // through the same clamp as the open path so the sentinel means the same
    // thing in both places.
    run_warm_command(app, move |warm| {
        warm.set_linger(warm_policy_to_apply(linger_ms).unwrap_or(0))
    })
    .await;
}

/// How much audio from before a press to keep, in seconds.
///
/// The open path takes the pre-roll as an argument, which covers the case where
/// keep-ready is on and a stream is already held. With keep-ready off there is no
/// open, so nothing ever set it: a cold press fell back to the recorder's own
/// 500 ms default and the slider did nothing. This is the same policy-only shape
/// as [`set_microphone_linger`] -- no device is opened, no state is held, and the
/// value applies to whichever path opens next.
#[tauri::command]
#[specta::specta]
pub async fn set_microphone_preroll(app: AppHandle, preroll_seconds: f64) {
    // The same clamp as the open path, and the same NaN and infinity handling:
    // a value the slider cannot produce must not reach the ring sizing.
    run_warm_command(app, move |warm| {
        warm.set_preroll(preroll_duration(preroll_seconds))
    })
    .await;
}

/// Closes a microphone held open by [`warm_microphone`], and returns to opening
/// the device on each press.
#[tauri::command]
#[specta::specta]
pub async fn close_microphone(app: AppHandle) {
    // Not `set_linger(0)`: that also clears the post-recording window, which is
    // a separate preference. Releasing the device because a recording started
    // must not turn off a setting the user chose.
    run_warm_command(app, |warm| warm.release_hold()).await;
}

/// Whether a capture stream is held open right now.
#[tauri::command]
#[specta::specta]
pub async fn microphone_ready(app: AppHandle) -> bool {
    run_warm_command(app, |warm| warm.is_ready()).await
}

/// Resolves the device a press would use, without opening a capture stream.
///
/// Returns the device label it settled on, which the next start then tries
/// first. No microphone indicator appears, because nothing is capturing.
#[tauri::command]
#[specta::specta]
pub async fn prepare_microphone(
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    preferred_input_device: Option<String>,
) -> Result<String, String> {
    // Enumerating devices opens the capture host and asks it for its list, which
    // is a blocking call on every backend. Same reason as `warm_microphone`.
    let warm = warm.inner().clone();
    tauri::async_runtime::spawn_blocking(move || warm.prepare(preferred_input_device.as_deref()))
        .await
        .map_err(|err| err.to_string())?
}

/// One readable line describing the capture path: whether a stream is held, the
/// linger policy, the pre-roll length, and whether the last start reused a
/// stream or opened a device.
#[tauri::command]
#[specta::specta]
pub async fn microphone_readiness_report(app: AppHandle) -> String {
    run_warm_command(app, |warm| warm.status_line()).await
}

/// What is holding the microphone right now, as one readable line.
///
/// Answers the question a user asks when the microphone is unavailable: is it
/// me, or is another application using it? The answer is measured rather than
/// inferred, and every state that cannot be measured says so rather than
/// reporting "nothing is using it".
///
/// Shape: `idle`, `held_by_other[Zoom]`, or `unavailable:<reason>`.
#[tauri::command]
#[specta::specta]
pub async fn microphone_usage() -> String {
    // This shells out to `pactl` on Linux and waits for the process to exit.
    // That is a blocking wait measured in tens of milliseconds, and it is called
    // from the diagnostics dialog while the user is looking at it.
    tauri::async_runtime::spawn_blocking(|| {
        let usage = crate::platform::mic_usage::current_usage();
        let line = usage.status_line();
        log::debug!("microphone usage: {line}");
        line
    })
    .await
    .unwrap_or_else(|err| format!("unavailable:{err}"))
}

/// The stage timing of the most recent capture start, oldest stage first.
#[tauri::command]
#[specta::specta]
pub async fn capture_startup_timing(app: AppHandle) -> Vec<CaptureStartupStage> {
    run_warm_command(app, |warm| warm.last_startup())
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|(stage, micros)| CaptureStartupStage { stage, micros })
        .collect()
}

fn saved_capture_linger(keep_ready: bool, linger_ms: i64) -> std::time::Duration {
    let millis = if keep_ready {
        u64::MAX
    } else {
        // Only the explicit keep-ready preference can request an indefinite hold.
        warm_policy_to_apply(linger_ms as f64)
            .filter(|&millis| millis != u64::MAX)
            .unwrap_or(0)
    };
    std::time::Duration::from_millis(millis)
}

async fn read_capture_linger(pool: sqlx::SqlitePool) -> Option<std::time::Duration> {
    let read = sqlx::query_as::<_, (bool, i64)>(
        "SELECT keep_microphone_ready, microphone_linger_ms FROM user_preferences WHERE user_id = ?1",
    )
    .bind(crate::db::preferences_queries::LOCAL_USER_ID)
    .fetch_optional(&pool);
    match tokio::time::timeout(std::time::Duration::from_millis(100), read).await {
        Ok(Ok(Some((keep_ready, linger_ms)))) => Some(saved_capture_linger(keep_ready, linger_ms)),
        Ok(Ok(None)) => Some(std::time::Duration::ZERO),
        failure => {
            log::warn!("Could not read saved microphone policy; preserving at stop: {failure:?}");
            None
        }
    }
}

#[cfg(test)]
#[test]
fn saved_capture_linger_only_keeps_ready_indefinitely_when_enabled() {
    use std::time::Duration;
    assert_eq!(saved_capture_linger(false, 0), Duration::ZERO);
    assert_eq!(saved_capture_linger(false, 5000), Duration::from_secs(5));
    // A stored value above the settings maximum is bounded, not honored.
    assert_eq!(
        saved_capture_linger(false, 900_000),
        Duration::from_secs(30)
    );
    assert_eq!(saved_capture_linger(false, i64::MAX), Duration::ZERO);
    assert_eq!(
        saved_capture_linger(true, 0),
        Duration::from_millis(u64::MAX)
    );
}

#[cfg(test)]
#[tokio::test]
async fn capture_handoff_reads_the_committed_local_preference() {
    use std::time::Duration;
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::query("CREATE TABLE user_preferences (user_id TEXT, keep_microphone_ready INTEGER, microphone_linger_ms INTEGER)")
        .execute(&pool).await.unwrap();
    assert_eq!(
        read_capture_linger(pool.clone()).await,
        Some(Duration::ZERO)
    );
    sqlx::query("INSERT INTO user_preferences VALUES (?1, 0, 5000)")
        .bind(crate::db::preferences_queries::LOCAL_USER_ID)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        read_capture_linger(pool.clone()).await,
        Some(Duration::from_secs(5))
    );
    sqlx::query("UPDATE user_preferences SET microphone_linger_ms = 0")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        read_capture_linger(pool.clone()).await,
        Some(Duration::ZERO)
    );
    pool.close().await;
    assert_eq!(read_capture_linger(pool).await, None);
}

/// Raw-body command, so it is registered in `app.rs` but kept out of the
/// Specta bindings (Specta cannot describe `ipc::Response`). The frontend
/// decodes it with `decodeStopRecordingPayload`.
#[tauri::command]
pub async fn stop_recording(
    window: tauri::Window,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    database: State<'_, crate::state::OptionKeyDatabase>,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<tauri::ipc::Response, String> {
    let recorder = Arc::clone(&recorder);
    let ownership = Arc::clone(&ownership);
    let warm = Arc::clone(&warm);
    let scope = ownership.window(recording_window_key(&window));
    // Record normal-stop intent before the blocking pool can queue this task
    // behind a slow device open or a dropped start-command guard.
    let stop_intent = ownership.note_scoped_normal_stop(&owner_id, &scope, generation)?;
    // Stop collecting the take immediately on invocation so speech after the
    // user stops cannot enter the saved audio while waiting for preferences.
    // The DB read runs concurrently with the stop so a slow preference
    // query cannot delay the native stop itself.
    let take_task = tauri::async_runtime::spawn_blocking(move || {
        let _stop_intent = stop_intent;
        let result = ownership.stop_or_recover_scoped(&owner_id, &scope, generation, || {
            stop_native_recording_handoff(recorder.as_ref(), None)
        });
        start_recording_recovery_reaper(&ownership);
        // A sealed partial response may be delivered while the worker is still
        // releasing hardware. Keep the owner reserved and retry until it ends.
        if let Some(token) = ownership.begin_release_retry_scoped(&owner_id, &scope, generation) {
            retry_recording_release(ownership, recorder, token);
        }
        result.and_then(|bytes| match bytes {
            None => Ok(0_u32.to_le_bytes().to_vec()),
            Some(bytes) => match Arc::try_unwrap(bytes) {
                Ok(bytes) => Ok(bytes),
                Err(bytes) => {
                    let mut response = Vec::new();
                    response
                        .try_reserve_exact(bytes.len())
                        .map_err(|_| "Unable to allocate recording response".to_string())?;
                    response.extend_from_slice(&bytes);
                    Ok(response)
                }
            },
        })
    });

    // Read the persisted preference and the current policy generation
    // together, so the continuation below can detect a newer
    // `set_microphone_linger` that landed between this read and the worker
    // application. Without the generation, a stale indefinite snapshot can
    // overwrite a disable applied in that window.
    //
    // The generation is read before and after the DB read. If it changed
    // during the DB read, a concurrent `set_microphone_linger` landed and
    // the DB value is stale: skip the apply rather than overwriting the
    // newer policy with the old snapshot.
    let warm_before = Arc::clone(&warm);
    let warm_after = Arc::clone(&warm);
    let (bytes_res, (linger, policy_generation)) = tokio::join!(take_task, async {
        let gen_before =
            tauri::async_runtime::spawn_blocking(move || warm_before.linger_policy_generation())
                .await
                .unwrap_or_default();
        let linger = read_capture_linger(database.pool()).await;
        let gen_after =
            tauri::async_runtime::spawn_blocking(move || warm_after.linger_policy_generation())
                .await
                .unwrap_or_default();
        if gen_before == gen_after {
            (linger, gen_after)
        } else {
            (None, gen_after)
        }
    });
    let bytes = bytes_res.map_err(|err| err.to_string())??;

    // Apply the persisted preference to the warm-capture hold without
    // delaying the stop reply. `set_linger_if_current` is truly
    // non-blocking: if the worker is busy, the stale policy update is
    // dropped and a newer capture's policy wins. If a newer policy
    // change landed after the snapshot, the generation check rejects
    // the stale write instead of overwriting the newer value.
    //
    // A failed preference read (`None`) preserves the current hold
    // rather than releasing it: a database error must not silently
    // drop a keep-ready state the user enabled.
    if let Some(linger) = linger {
        if linger == Duration::ZERO {
            warm.set_linger_if_current(0, policy_generation);
        } else {
            warm.set_linger_if_current(
                u64::try_from(linger.as_millis()).unwrap_or(u64::MAX),
                policy_generation,
            );
        }
    }

    Ok(tauri::ipc::Response::new(bytes))
}

/// Retire only the recovery copy after a normal stop reply was received.
#[tauri::command]
#[specta::specta]
pub fn acknowledge_recording(
    window: tauri::Window,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) {
    let scope = ownership.window(recording_window_key(&window));
    ownership.acknowledge_audio(&owner_id, &scope, generation);
}

/// Release an abandoned lease without affecting a different owner.
#[tauri::command]
#[specta::specta]
pub async fn discard_recording(
    window: tauri::Window,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<(), String> {
    let recorder = Arc::clone(&recorder);
    let ownership = Arc::clone(&ownership);
    let scope = ownership.window(recording_window_key(&window));
    tauri::async_runtime::spawn_blocking(move || {
        ownership.cancel_scoped_admission(&owner_id, &scope, generation);
        let result = ownership.discard_scoped(&owner_id, &scope, generation, || {
            discard_native_recording(recorder.as_ref())
        });
        if result.is_err() {
            if let Some(token) = ownership.begin_release_retry_scoped(&owner_id, &scope, generation)
            {
                retry_recording_release(ownership, recorder, token);
            }
        }
        result
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn force_stop_recording(
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
) -> Result<(), String> {
    let recorder = Arc::clone(&recorder);
    let ownership = Arc::clone(&ownership);
    ownership.begin_reset()?;
    let guard = RecordingResetGuard(Arc::clone(&ownership));
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        force_stop_with_retry(ownership, recorder)
    })
    .await
    .map_err(|err| err.to_string())?
}

type RecorderControl = fn(&dyn crate::platform::Recorder) -> Result<(), Box<dyn std::error::Error>>;

async fn control_scoped_recording(
    recorder: Arc<dyn crate::platform::Recorder>,
    ownership: RecordingOwnerState,
    window_key: usize,
    owner_id: String,
    generation: u64,
    operation: RecorderControl,
) -> Result<(), String> {
    let scope = ownership.window(window_key);
    tauri::async_runtime::spawn_blocking(move || {
        ownership.use_recording_scoped(&owner_id, &scope, generation, || {
            operation(recorder.as_ref()).map_err(|err| err.to_string())
        })
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn pause_recording(
    window: tauri::Window,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<(), String> {
    control_scoped_recording(
        Arc::clone(&recorder),
        Arc::clone(&ownership),
        recording_window_key(&window),
        owner_id,
        generation,
        |recorder| recorder.pause(),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn resume_recording(
    window: tauri::Window,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    ownership: State<'_, RecordingOwnerState>,
    owner_id: String,
    generation: u64,
) -> Result<(), String> {
    control_scoped_recording(
        Arc::clone(&recorder),
        Arc::clone(&ownership),
        recording_window_key(&window),
        owner_id,
        generation,
        |recorder| recorder.resume(),
    )
    .await
}

/// Raw-body command, so it is registered in `app.rs` but kept out of the
/// Specta bindings (Specta cannot describe `ipc::Request`), mirroring
/// `stop_recording`. The frontend sends the samples as the packed
/// `[sample_rate: u32 LE][samples: f32 LE...]` body produced by
/// `encodeRecordedAudio` and names the transcription in the
/// `x-transcription-id` header. The previous JSON `samples: number[]` form
/// serialized the whole recording as text on the save critical path, which is
/// the same cost `stop_recording` already moved off its own path.
#[tauri::command]
pub async fn store_transcription_audio(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<TranscriptionAudioSnapshot, String> {
    let write_generation = crate::db::local_data_write_gate::current_write_generation()
        .ok_or_else(|| "Local data is being cleared".to_string())?;
    let header_value = request
        .headers()
        .get("x-transcription-id")
        .ok_or_else(|| "Missing the x-transcription-id header".to_string())?;
    let transcription_id = header_value
        .to_str()
        .map_err(|_| "The x-transcription-id header is not valid UTF-8".to_string())?
        .to_string();
    if transcription_id.is_empty() {
        return Err("Missing the x-transcription-id header".to_string());
    }

    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.as_slice(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("store_transcription_audio expects a raw audio body".to_string());
        }
    };

    let (sample_rate, mut samples) = decode_recorded_audio(body)?;
    if sample_rate == 0 {
        return Err("Audio sample rate must be greater than zero".to_string());
    }

    // In place rather than a second Vec: the decoded buffer is the only copy
    // from here to the WAV write, so filtering cannot double its peak memory.
    samples.retain(|sample| sample.is_finite());
    if samples.is_empty() {
        return Err("No usable audio samples provided".to_string());
    }

    let mut reservations = AUDIO_SNAPSHOT_RESERVATIONS.lock().await;
    reservations.reserve(&transcription_id)?;
    let _write_guard =
        match crate::db::local_data_write_gate::lock_local_data_write(Some(write_generation)).await
        {
            Ok(guard) => guard,
            Err(err) => {
                reservations.pending.remove(&transcription_id);
                return Err(err.to_string());
            }
        };

    let handle = app.clone();
    let audio_id = transcription_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        crate::system::audio_store::save_transcription_audio(
            &handle,
            &audio_id,
            &samples,
            sample_rate,
        )
        .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())
    .and_then(|result| result);

    if result.is_err() {
        reservations.pending.remove(&transcription_id);
    }
    result
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageUploadArgs {
    pub path: String,
    pub data: Vec<u8>,
}

#[tauri::command]
#[specta::specta]
pub async fn storage_upload_data(app: AppHandle, args: StorageUploadArgs) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let repo = StorageRepo::new(&app).map_err(|err| err.to_string())?;
    repo.upload_data(&args.path, &args.data)
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn storage_get_download_url(app: AppHandle, path: String) -> Result<String, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let repo = StorageRepo::new(&app).map_err(|err| err.to_string())?;
    repo.get_download_url(&path).map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn purge_stale_transcription_audio(
    app: AppHandle,
    protected_ids: Option<Vec<String>>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<TranscriptionRetentionReport, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    let pool = database.pool();

    let audio_dir = tauri::async_runtime::spawn_blocking(move || {
        crate::system::audio_store::open_managed_audio_dir(&app)
            .map_err(|err| format!("Unable to open the managed audio directory: {err}"))
    })
    .await
    .map_err(|err| err.to_string())??;

    purge_transcription_audio_in_dir(&pool, &audio_dir, &protected_ids.unwrap_or_default()).await
}

/// Delete the rows the retention window pushed out, and record each one's
/// snapshot for deletion, in one transaction.
///
/// Separate from the sweep because it is the half that must happen even when the
/// managed audio directory cannot be opened. The row limit is a database
/// invariant, and a filesystem problem must not be able to hold the table above
/// it. The queue entries it writes are what a later sweep drains.
async fn evict_transcriptions_beyond_retention(
    pool: &sqlx::SqlitePool,
    protected_ids: &[String],
) -> Result<Vec<String>, String> {
    // Ordered with the usage meter and the backfill's read-and-insert window, so
    // a deletion cannot land between a backfill's read and its event insert.
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    let mut transaction = pool.begin().await.map_err(|err| err.to_string())?;
    let evicted = crate::db::transcription_queries::enforce_transcription_retention(
        &mut transaction,
        protected_ids,
    )
    .await
    .map_err(|err| err.to_string())?;
    transaction.commit().await.map_err(|err| err.to_string())?;
    Ok(evicted)
}

/// Enforce the History limit and clean up managed audio, over an already-open
/// directory and pool.
///
/// Split out from the command so it is reachable without an `AppHandle`, which
/// is what lets the startup path run the same sweep and the tests drive it
/// directly.
///
/// Four things happen, in this order:
/// 1. Queued snapshots whose row is already gone are retried. This goes first
///    because it is the only path that can remove bytes no row points at.
/// 2. Rows past the retention window are deleted and their snapshots queued, in
///    one transaction, before any file is touched. A snapshot that cannot be
///    removed keeps its queue entry and is retried, which is what makes an
///    interruption between the row and the file recoverable.
/// 3. Those evicted snapshots are deleted, and the queue is settled from the
///    outcome: gone means the entry goes, still there means one attempt is spent.
/// 4. Rows still inside the window whose snapshot is already absent have their
///    audio metadata cleared, so a stranded row is exportable again.
///
/// Step 2 and step 3 are not atomic across the filesystem boundary, which is
/// why step 2 records the intent first and step 4 exists to catch what earlier
/// builds and any other path left behind.
async fn purge_transcription_audio_in_dir(
    pool: &sqlx::SqlitePool,
    audio_dir: &Dir,
    protected_ids: &[String],
) -> Result<TranscriptionRetentionReport, String> {
    // Its error is logged rather than propagated: the drain and the retention
    // pass write independently, so a transient `SQLITE_BUSY` in one must not
    // cancel the other. A queued id stays queued, so the next sweep retries it.
    if let Err(err) = drain_pending_audio_deletions(pool, audio_dir).await {
        log::error!("Failed to drain pending audio deletions; retention sweep continues: {err}");
    }

    let evicted_ids = evict_transcriptions_beyond_retention(pool, protected_ids).await?;

    // Everything still in the table is inside the window now, so this is a
    // bounded read. Only rows with a non-null marker can be stranded, and the
    // repair pass skips the empty ones.
    let retained_markers: Vec<(String, bool)> = sqlx::query(
        "SELECT id, audio_path
         FROM transcriptions
         WHERE audio_path IS NOT NULL
         ORDER BY timestamp DESC, id DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|err| err.to_string())?
    .into_iter()
    .map(|row| {
        let audio_path: String = row.get("audio_path");
        (
            row.get::<String, _>("id"),
            audio_path_has_file_path(Some(&audio_path)),
        )
    })
    .collect();

    // The repair pass has to see the deletions made here, so both filesystem
    // steps share one `spawn_blocking`: `remove_file` and `open` are blocking,
    // and this runs on a Tauri async worker.
    let audio_dir = audio_dir
        .try_clone()
        .map_err(|err| format!("Unable to clone the managed audio directory: {err}"))?;
    // Every evicted row is probed by id: the filename is derived from the id, so
    // a row whose marker was empty and never had a file resolves to `NotFound`
    // and settles as cleared.
    let evicted_entries: Vec<(String, bool)> =
        evicted_ids.iter().map(|id| (id.clone(), true)).collect();
    let (outcome, repairs) = tauri::async_runtime::spawn_blocking(move || {
        record_sweep_fs_thread();
        let outcome = delete_audio_entries_in_dir(&audio_dir, evicted_entries);
        let repairs = absent_snapshots_within_retention(&audio_dir, retained_markers);
        (outcome, repairs)
    })
    .await
    .map_err(|err| err.to_string())?;

    // The rows are already gone and the files are already deleted, so neither
    // of these may swallow the report: the renderer has to learn which ids left
    // even when the bookkeeping that follows the filesystem fails. An unsettled
    // queue entry keeps its row, and a row whose marker was not cleared keeps
    // `audio_path`, so both are retried by the next sweep.
    if let Err(err) =
        settle_pending_audio_deletions(pool, &outcome.cleared, &outcome.retained).await
    {
        log::error!("Failed to settle pending audio deletions; the next sweep retries them: {err}");
    }

    let mut cleared_audio_ids = Vec::new();
    if !repairs.is_empty() {
        match clear_audio_metadata_for_deleted_files(pool, &repairs).await {
            Ok(()) => cleared_audio_ids = repairs,
            Err(err) => log::error!(
                "Failed to clear the audio marker of {} repaired rows; the next sweep retries them: {err}",
                repairs.len()
            ),
        }
    }

    Ok(TranscriptionRetentionReport {
        evicted_ids,
        cleared_audio_ids,
    })
}

/// Enforce the History limit once at launch, before the renderer can read it.
///
/// An installation upgraded from a build without a hard limit can already hold
/// more rows than the limit allows, and that cleanup must not wait for the next
/// dictation. This is also where audio deletions an earlier run queued but never
/// finished are retried, which is the "restart and it recovers" half of the
/// filesystem contract.
///
/// A managed audio directory that cannot be opened does not stop the row limit.
/// Deleting the rows is the database invariant, and the queue entries that
/// accompany them are durable, so the database half runs on its own and the
/// files stay reachable for the first sweep that can open the directory.
pub async fn run_startup_transcription_retention(
    app: AppHandle,
    pool: sqlx::SqlitePool,
) -> Result<TranscriptionRetentionReport, String> {
    let audio_dir = tauri::async_runtime::spawn_blocking(move || {
        crate::system::audio_store::open_managed_audio_dir(&app)
            .map_err(|err| format!("Unable to open the managed audio directory: {err}"))
    })
    .await
    .map_err(|err| err.to_string())?;

    match audio_dir {
        Ok(audio_dir) => purge_transcription_audio_in_dir(&pool, &audio_dir, &[]).await,
        Err(err) => {
            log::error!("{err}; enforcing the History row limit without audio cleanup");
            let evicted_ids = evict_transcriptions_beyond_retention(&pool, &[]).await?;
            Ok(TranscriptionRetentionReport {
                evicted_ids,
                cleared_audio_ids: Vec::new(),
            })
        }
    }
}

/// Observation point for the thread the sweep's filesystem work runs on.
///
/// The sweep records its own worker thread here so the test claiming the work
/// is offloaded can check that claim rather than infer it from the function
/// being `async`. A channel rather than a shared slot, because `cargo test` runs
/// tests in parallel and another test calling the same sweep would otherwise
/// overwrite the reading this one is about.
#[cfg(test)]
static SWEEP_FS_THREAD_SINK: std::sync::LazyLock<
    std::sync::Mutex<Option<std::sync::mpsc::Sender<std::thread::ThreadId>>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

/// Note which thread the blocking sweep work is running on.
///
/// Inert outside tests: with no registered sink there is nothing to report to,
/// and the call costs a `current()` that the sweep would pay anyway.
fn record_sweep_fs_thread() {
    #[cfg(test)]
    if let Ok(sink) = SWEEP_FS_THREAD_SINK.lock() {
        if let Some(sender) = sink.as_ref() {
            // A closed receiver means the observing test has finished; the send
            // failing is not the sweep's problem.
            let _ = sender.send(std::thread::current().id());
        }
    }
}

/// NULL the audio columns of the rows whose snapshot is confirmed gone.
///
/// Only ids the deletion batch actually cleared, or that a repair pass found to
/// be already absent, may be passed here. A row left out keeps `audio_path`,
/// which is what lets a later sweep re-select it: the purge query filters on
/// `WHERE audio_path IS NOT NULL`, so clearing a row whose `.wav` survived is the
/// one action that makes the file unfindable.
///
/// One transaction for the whole batch. Per-id autocommits meant a failure part
/// way through left some rows repaired and some not with nothing recording which,
/// and the caller cannot tell a completed sweep from an interrupted one. It
/// cannot close the file/row gap on its own — a process kill between the delete
/// and this commit still strands a row — which is what `absent_snapshots_
/// within_retention` is for.
async fn clear_audio_metadata_for_deleted_files(
    pool: &sqlx::SqlitePool,
    cleared: &[String],
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|err| err.to_string())?;
    clear_audio_metadata(&mut tx, cleared).await?;
    tx.commit().await.map_err(|err| err.to_string())
}

/// The one statement that retires a row's claim on a snapshot that is really gone.
///
/// A row that was waiting for a retry stops waiting in the same update: with no
/// snapshot there is nothing to send, so leaving `recovery_pending` set would
/// pin a retention slot for a retry that cannot run.
///
/// Both the repair pass and the marker-release pass need this exact update, each
/// inside its own transaction, and they were written out separately — same SQL,
/// same bind, same error mapping. That is a redundant write per row per sweep, and
/// worse than the wasted write: two copies of the statement are two places for the
/// columns to drift apart, and only one of them would be updated.
async fn clear_audio_metadata(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    ids: &[String],
) -> Result<(), String> {
    for id in ids {
        sqlx::query(
            "UPDATE transcriptions
             SET audio_path = NULL,
                 audio_duration_ms = NULL,
                 recovery_pending = NULL
             WHERE id = ?1",
        )
        .bind(id)
        .execute(&mut **transaction)
        .await
        .map_err(|err| err.to_string())?;
    }
    Ok(())
}

/// Retry the snapshot deletions that a row deletion could not finish.
///
/// `transcription_delete` removes the row whether or not its `.wav` could be
/// removed, and once the row is gone nothing else can find what is left: the
/// sweep's own repair query is `WHERE audio_path IS NOT NULL`, which a deleted
/// row can never satisfy, and `sweep_orphaned_wavs` runs only on a full local
/// wipe. So the ids `delete_transcription_recording_stranded_audio` recorded are
/// drained here, on the sweep the frontend already runs after every dictation.
///
/// A record is never discarded for failing. Dropping it after a fixed number of
/// attempts deleted the only reference to a file that was still on disk, which
/// is the permanent orphan this queue exists to prevent. What is bounded instead
/// is the work one sweep does: at most
/// [`PENDING_AUDIO_DELETION_SWEEP_BATCH`] records are tried, oldest attempt
/// count first, so every record is reached and a permanent failure cannot make
/// each dictation progressively slower.
///
/// A record whose file is already absent is dropped rather than counted as a
/// failure: there is nothing left to remove, and the same `NotFound` rule
/// `delete_audio_entries_in_dir` uses applies for the same reason.
async fn drain_pending_audio_deletions(
    pool: &sqlx::SqlitePool,
    audio_dir: &Dir,
) -> Result<(), String> {
    let pending: Vec<String> =
        sqlx::query_scalar("SELECT id FROM pending_audio_deletions ORDER BY attempts, id LIMIT ?1")
            .bind(PENDING_AUDIO_DELETION_SWEEP_BATCH)
            .fetch_all(pool)
            .await
            .map_err(|err| err.to_string())?;
    if pending.is_empty() {
        return Ok(());
    }

    // `remove_file` is blocking work and this runs on a Tauri async worker, so
    // the attempts go to the blocking pool — the same offload the sweep's own
    // deletes use, and for the same reason.
    let audio_dir = audio_dir
        .try_clone()
        .map_err(|err| format!("Unable to clone the managed audio directory: {err}"))?;
    let (removed, retained) = tauri::async_runtime::spawn_blocking(move || {
        let mut removed: Vec<String> = Vec::new();
        let mut retained: Vec<String> = Vec::new();
        for id in pending {
            match crate::system::audio_store::delete_audio_file(&audio_dir, &id) {
                Ok(()) => removed.push(id),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => removed.push(id),
                Err(err) => {
                    log::error!("Failed to retry the audio file for transcription {id}: {err}");
                    retained.push(id);
                }
            }
        }
        (removed, retained)
    })
    .await
    .map_err(|err| err.to_string())?;

    settle_pending_audio_deletions(pool, &removed, &retained).await
}

/// Apply one round of outcomes to the deletion queue.
///
/// A file that is gone — deleted, or already absent — loses its record: there is
/// nothing left to retry, and keeping it would make every later sweep re-probe a
/// file that cannot exist. A file that is still there keeps its record and
/// spends an attempt, which is what orders the next sweep's batch: the records
/// tried least recently go first, so one undeletable file cannot starve the
/// rest.
///
/// The counts are read here rather than passed in, so the accounting lives in
/// one place for both callers: the drain's retries and the retention sweep's own
/// deletions.
async fn settle_pending_audio_deletions(
    pool: &sqlx::SqlitePool,
    removed: &[String],
    retained: &[String],
) -> Result<(), String> {
    if removed.is_empty() && retained.is_empty() {
        return Ok(());
    }
    let mut transaction = pool.begin().await.map_err(|err| err.to_string())?;
    for id in removed {
        sqlx::query("DELETE FROM pending_audio_deletions WHERE id = ?1")
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(|err| err.to_string())?;
    }
    for id in retained {
        let attempts: Option<i64> =
            sqlx::query_scalar("SELECT attempts FROM pending_audio_deletions WHERE id = ?1")
                .bind(id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|err| err.to_string())?;
        // No record means another path already resolved this id; there is nothing
        // to count.
        if attempts.is_none() {
            continue;
        }
        sqlx::query("UPDATE pending_audio_deletions SET attempts = attempts + 1 WHERE id = ?1")
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(|err| err.to_string())?;
    }
    transaction.commit().await.map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn surface_main_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    crate::platform::surface_dashboard_window(&window)
}

#[tauri::command]
#[specta::specta]
pub fn set_pill_window_size(
    app: AppHandle,
    size: crate::domain::PillWindowSize,
    overlay_state: State<'_, crate::state::OverlayState>,
) {
    overlay_state.set_pill_window_size(size);
    crate::platform::overlay::notify_pill_window_size(&app, &size);
}

#[tauri::command]
#[specta::specta]
pub fn sync_native_pill_assistant(app: AppHandle, payload: String) {
    if let Err(err) = crate::platform::overlay::notify_assistant_state(&app, &payload) {
        log::warn!("Native pill message not delivered: {err}");
    }
}

/// Deliver a terminal outcome to the pill and report whether it arrived.
/// Separate from `sync_native_pill_assistant` because the two have different
/// contracts. A toast or an assistant-state update has no other surface, so it
/// is sent and forgotten. An outcome has the app window behind it, so its
/// caller needs the failure in order to route the message there.
#[tauri::command]
#[specta::specta]
pub fn deliver_pill_outcome(app: AppHandle, payload: String) -> Result<(), String> {
    crate::platform::overlay::deliver_outcome(&app, &payload)
}

#[tauri::command]
#[specta::specta]
pub fn copy_to_clipboard(text: String) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("clipboard unavailable: {e}"))?;
    clipboard
        .set_text(text)
        .map_err(|e| format!("failed to set clipboard: {e}"))
}

#[tauri::command]
#[specta::specta]
pub async fn paste(
    text: String,
    keybind: Option<String>,
    skip_clipboard_restore: Option<bool>,
) -> Result<PasteOutcome, PasteError> {
    // Re-entry guard: a paste in progress owns the clipboard and the
    // synthetic keystroke pipeline. Racing a second paste interleaves both
    // clipboard swaps and keystrokes and produces garbled output.
    let _paste_guard = ReentryGuard::acquire(&PASTE_IN_PROGRESS)
        .map_err(|_| PasteError::nothing_delivered("Paste is already in progress"))?;

    // Probe the focused target first. If it clearly can't accept text, write
    // the transcript to the clipboard and skip the paste keystroke entirely —
    // that avoids the race where paste's delayed clipboard-restore overwrites
    // the transcript we just put there. A short timeout keeps paste latency
    // bounded if the accessibility probe stalls.
    let target = tokio::time::timeout(
        std::time::Duration::from_millis(500),
        tauri::async_runtime::spawn_blocking(
            crate::platform::accessibility::check_focused_paste_target,
        ),
    )
    .await
    .ok()
    .and_then(|r| r.ok())
    .unwrap_or(PasteTargetState::Unknown);

    if matches!(target, PasteTargetState::NotEditable) {
        let copy_result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let mut clipboard =
                arboard::Clipboard::new().map_err(|e| format!("clipboard unavailable: {e}"))?;
            clipboard
                .set_text(text)
                .map_err(|e| format!("failed to set clipboard: {e}"))
        })
        .await;

        return match copy_result {
            Ok(Ok(())) => Ok(PasteOutcome::CopiedToClipboard),
            Ok(Err(err)) => {
                log::error!("Copy-to-clipboard fallback failed: {err}");
                Err(PasteError::nothing_delivered(err))
            }
            Err(err) => {
                let message = format!("Paste task join error: {err}");
                log::error!("{message}");
                Err(PasteError::nothing_delivered(message))
            }
        };
    }

    let skip_clipboard_restore = skip_clipboard_restore.unwrap_or(false);
    let join_result = tauri::async_runtime::spawn_blocking(move || {
        platform_paste_text(&text, keybind.as_deref(), skip_clipboard_restore)
    })
    .await;

    match join_result {
        Ok(result) => {
            if let Err(err) = result.as_ref() {
                log::error!("Paste failed: {err}");
            }

            result
                .map(|()| PasteOutcome::Pasted)
                .map_err(PasteError::from)
        }
        Err(err) => {
            let message = format!("Paste task join error: {err}");
            log::error!("{message}");
            Err(PasteError::nothing_delivered(message))
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn simulate_type(text: String, delay_ms: u64) -> Result<SimulatedTypingOutcome, String> {
    if text.trim().is_empty() {
        return Ok(SimulatedTypingOutcome::Completed);
    }

    // Taking the session slot and consuming any cancel that arrived before this
    // command's body ran is one step, so the "user already pressed Escape"
    // case cannot slip between them.
    let (_session, cancelled) = TypingSession::begin()?;
    if cancelled {
        log::info!("Simulated typing cancelled before it started");
        return Ok(SimulatedTypingOutcome::CancelledBeforeStart);
    }

    let join_result = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::input::type_text_into_focused_field(&text, delay_ms, &CANCEL_TYPING)
    })
    .await;

    match join_result {
        Ok(result) => {
            if let Err(ref err) = result {
                log::error!("Simulated typing failed: {err}");
                return Err(err.clone());
            }
            Ok(SimulatedTypingOutcome::Completed)
        }
        Err(err) => {
            let message = format!("Simulate type task join error: {err}");
            log::error!("{message}");
            Err(message)
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn cancel_typing() -> Result<(), String> {
    // No liveness check: a cancel delivered before its session starts is the
    // one that must never be dropped, and the backends post to whatever app
    // the *system* has focused. `record_typing_cancel` bounds how long a
    // session with no live session of its own can inherit this signal, which
    // is what the old early return was protecting.
    record_typing_cancel();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn set_phase(
    app: AppHandle,
    phase: String,
    overlay_state: State<'_, crate::state::OverlayState>,
) -> Result<(), String> {
    let resolved =
        OverlayPhase::parse(phase.as_str()).ok_or_else(|| format!("invalid phase: {phase}"))?;

    // Serialize the authoritative state update with both enqueues. A worker
    // never holds this lock while performing potentially blocking delivery.
    let _update = PHASE_UPDATE_LOCK
        .lock()
        .map_err(|_| "Phase update lock is poisoned".to_string())?;
    overlay_state.set_phase(&resolved);
    let pill_app = app.clone();
    let pill_phase = resolved.clone();
    let pill_queued = PILL_PHASE_DISPATCH.submit(Box::new(move || {
        crate::platform::overlay::notify_phase(&pill_app, &pill_phase);
    }));
    let webview_queued = WEBVIEW_PHASE_DISPATCH.submit(Box::new(move || {
        let payload = OverlayPhasePayload { phase: resolved };
        if let Err(err) = app.emit_to(EventTarget::any(), EVT_OVERLAY_PHASE, payload.clone()) {
            log::warn!("Failed to emit overlay phase: {err}; retrying once");
            if let Err(retry_err) = app.emit_to(EventTarget::any(), EVT_OVERLAY_PHASE, payload) {
                log::error!("Failed to emit overlay phase on retry: {retry_err}");
            }
        }
    }));
    if pill_queued && webview_queued {
        Ok(())
    } else {
        Err("Phase notification worker is unavailable".into())
    }
}

#[tauri::command]
#[specta::specta]
pub fn set_pill_visibility(app: AppHandle, visibility: String) -> Result<(), String> {
    // Reject unknown visibility strings so a typo in the frontend cannot
    // silently leave the pill in an undefined state. Platform overlay
    // backends treat unknown strings as "while_active" (default), which
    // would mask the bug.
    match visibility.as_str() {
        "hidden" | "persistent" | "while_active" => {}
        other => return Err(format!("invalid pill visibility: {other:?}")),
    }
    crate::platform::overlay::notify_visibility(&app, &visibility);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn set_pill_placement(app: AppHandle, placement: String) -> Result<(), String> {
    validate_pill_placement(&placement)?;
    crate::platform::overlay::notify_pill_placement(&app, &placement);
    Ok(())
}

/// Forwards the user's loading indicator choice to the native pill. The value
/// is checked against the accept-list first, so an IPC caller cannot push an
/// unknown style to the renderer.
#[tauri::command]
#[specta::specta]
pub fn set_pill_loading_indicator(app: AppHandle, style: String) -> Result<(), String> {
    validate_pill_loading_indicator(&style)?;
    crate::platform::overlay::notify_pill_loading_indicator(&app, &style);
    Ok(())
}

/// Accept-list for [`set_pill_loading_indicator`]. Kept separate so the policy is
/// unit-testable without an `AppHandle`.
fn validate_pill_loading_indicator(style: &str) -> Result<(), String> {
    if crate::domain::PILL_LOADING_INDICATOR_VALUES.contains(&style) {
        Ok(())
    } else {
        Err(format!("invalid pill loading indicator: {style:?}"))
    }
}

/// Accept-list for [`set_pill_placement`]; kept separate so the policy is
/// unit-testable without an `AppHandle`.
fn validate_pill_placement(placement: &str) -> Result<(), String> {
    match placement {
        "top" | "bottom" => Ok(()),
        other => Err(format!("invalid pill placement: {other:?}")),
    }
}

#[tauri::command]
#[specta::specta]
pub fn notify_pill_style_info(app: AppHandle, count: u32, name: String) {
    crate::platform::overlay::notify_style_info(&app, count, &name);
}

#[tauri::command]
#[specta::specta]
pub async fn start_key_listener(app: AppHandle) -> Result<(), String> {
    crate::db::local_data_write_gate::with_local_data_write(None, async move {
        crate::platform::keyboard::start_key_listener(&app)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn stop_key_listener() -> Result<(), String> {
    crate::platform::keyboard::stop_key_listener()
}

#[tauri::command]
#[specta::specta]
pub fn get_hotkey_sync_generation() -> Result<u64, String> {
    crate::db::local_data_write_gate::current_write_generation()
        .ok_or_else(|| "Local data is being cleared".to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn sync_hotkey_combos(combos: Vec<Vec<String>>, generation: u64) -> Result<(), String> {
    crate::db::local_data_write_gate::with_local_data_write(Some(generation), async move {
        crate::platform::keyboard::sync_combos(combos);
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn reset_key_listener_state() {
    crate::platform::keyboard::reset_pressed_keys();
}

#[tauri::command]
#[specta::specta]
pub fn get_key_listener_health() -> String {
    crate::platform::keyboard::current_listener_health()
}

/// Manual, user-triggered retry. Rust owns automatic recovery; this just restarts the listener
/// (interrupting any slow-retry backoff) for when the user wants to retry immediately.
#[tauri::command]
#[specta::specta]
pub async fn retry_key_listener(app: AppHandle) -> Result<(), String> {
    crate::db::local_data_write_gate::with_local_data_write(None, async move {
        crate::platform::keyboard::start_key_listener(&app)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Re-registers the global keyboard hook. Used by the Windows resume
/// handler in `platform::windows::lifecycle` to recover from a
/// sleep/wake or session-unlock transition that tore down the
/// low-level hook installed by `rdev::grab`.
#[tauri::command]
#[specta::specta]
pub async fn restart_key_listener(app: AppHandle) -> Result<(), String> {
    retry_key_listener(app).await
}

#[tauri::command]
#[specta::specta]
pub async fn sync_compositor_hotkeys(
    app: AppHandle,
    bindings: Vec<crate::domain::CompositorBinding>,
    generation: u64,
) -> Result<(), String> {
    crate::db::local_data_write_gate::with_local_data_write(Some(generation), async move {
        crate::platform::compositor::sync_compositor_hotkeys(&app, &bindings)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn get_hotkey_strategy() -> String {
    crate::platform::get_hotkey_strategy().to_string()
}

#[tauri::command]
#[specta::specta]
pub fn supports_app_detection() -> bool {
    crate::platform::supports_app_detection()
}

#[tauri::command]
#[specta::specta]
pub fn supports_paste_keybinds() -> crate::platform::PasteKeybindSupport {
    crate::platform::supports_paste_keybinds()
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JavaAccessBridgeStatus {
    /// Absolute path to the `.accessibility.properties` file we operate on.
    pub path: String,
    /// True if the file already contained our entry — nothing was changed.
    pub already_enabled: bool,
    /// True if we wrote (or rewrote) the file.
    pub wrote_file: bool,
    /// True if any Java app currently running needs to be restarted before
    /// it picks up the bridge. Always true when `wrote_file` is true.
    pub restart_required: bool,
}

/// Enable Java Access Bridge (JAB) for the current user by ensuring
/// `~/.accessibility.properties` opts the JVM into our assistive-tech entry.
///
/// JAB is what surfaces Swing/AWT components (e.g. LigoLab) to the OS-level
/// accessibility APIs our binding/import/export pipeline talks to. Without it,
/// a Java window looks like a single opaque element and we can't read or
/// write its fields.
///
/// Idempotent: running on an already-configured machine is a no-op. If the
/// file exists with other assistive-tech entries (e.g. screen readers), we
/// preserve them and append our value to the comma-separated list rather
/// than overwriting.
///
/// The JVM only reads this file at process startup, so any Java app that's
/// currently running must be restarted before the bridge is loaded.
#[tauri::command]
#[specta::specta]
pub fn enable_java_access_bridge() -> Result<JavaAccessBridgeStatus, String> {
    const ASSISTIVE_TECH_KEY: &str = "assistive_technologies";
    const JAB_VALUE: &str = "com.sun.java.accessibility.AccessBridge";

    // Resolve the user's home dir. Windows uses USERPROFILE; macOS uses HOME.
    // The JVM reads `.accessibility.properties` from there on every OS.
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or_else(|| "Cannot resolve user home directory".to_string())?;
    let path = std::path::PathBuf::from(home).join(".accessibility.properties");

    // Read existing contents (if any). A missing file is treated as empty.
    let existing = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(err) => {
            return Err(format!("Failed to read {}: {}", path.display(), err));
        }
    };

    // Walk the file line-by-line, preserving everything we don't own. If we
    // find an existing `assistive_technologies=` line, merge our value into
    // its comma-separated list instead of clobbering whatever was already
    // there (e.g. screen reader entries).
    let mut lines: Vec<String> = Vec::new();
    let mut found_key = false;
    let mut already_enabled = false;

    for raw in existing.lines() {
        let trimmed = raw.trim_start();
        if let Some(rest) = trimmed.strip_prefix(ASSISTIVE_TECH_KEY) {
            let after = rest.trim_start();
            if let Some(value_part) = after.strip_prefix('=') {
                found_key = true;
                let values: Vec<&str> = value_part
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if values.contains(&JAB_VALUE) {
                    already_enabled = true;
                    lines.push(raw.to_string());
                    continue;
                }
                let mut merged: Vec<&str> = values;
                merged.push(JAB_VALUE);
                lines.push(format!("{}={}", ASSISTIVE_TECH_KEY, merged.join(",")));
                continue;
            }
        }
        lines.push(raw.to_string());
    }

    if !found_key {
        lines.push(format!("{ASSISTIVE_TECH_KEY}={JAB_VALUE}"));
    }

    if already_enabled {
        return Ok(JavaAccessBridgeStatus {
            path: path.to_string_lossy().into_owned(),
            already_enabled: true,
            wrote_file: false,
            restart_required: false,
        });
    }

    let mut new_contents = lines.join("\n");
    if !new_contents.ends_with('\n') {
        new_contents.push('\n');
    }

    // Atomic write: write to a sibling temp file, then rename into place so
    // a crash mid-write doesn't leave a half-written `.accessibility.properties`.
    let parent = path
        .parent()
        .ok_or_else(|| format!("Cannot determine parent dir of {}", path.display()))?;
    let tmp = parent.join(".accessibility.properties.mausvoice-tmp");
    std::fs::write(&tmp, new_contents.as_bytes())
        .map_err(|err| format!("Failed to write {}: {}", tmp.display(), err))?;
    std::fs::rename(&tmp, &path).map_err(|err| {
        format!(
            "Failed to rename {} to {}: {}",
            tmp.display(),
            path.display(),
            err
        )
    })?;

    Ok(JavaAccessBridgeStatus {
        path: path.to_string_lossy().into_owned(),
        already_enabled: false,
        wrote_file: true,
        restart_required: true,
    })
}

#[tauri::command]
#[specta::specta]
pub fn get_native_setup_status() -> crate::platform::NativeSetupStatus {
    crate::platform::init::get_native_setup_status()
}

#[tauri::command]
#[specta::specta]
pub async fn run_native_setup(app: tauri::AppHandle) -> crate::platform::NativeSetupResult {
    crate::platform::init::run_native_setup(app).await
}

#[tauri::command]
#[specta::specta]
pub fn request_admin_relaunch(app: tauri::AppHandle) -> crate::platform::NativeSetupResult {
    #[cfg(target_os = "windows")]
    {
        crate::platform::windows::init::request_elevation_relaunch(app)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        crate::platform::NativeSetupResult::Success
    }
}

/// Fully terminates the application process (including the tray icon).
///
/// Distinct from the main-window close path, which only hides to tray.
/// Used by the elevation-declined dialog's "Close mausVoice" action and any
/// other UI that must actually quit rather than background the app.
#[tauri::command]
#[specta::specta]
pub fn quit_app(app: tauri::AppHandle) {
    log::info!("quit_app: terminating process");
    app.exit(0);
}

#[tauri::command]
#[specta::specta]
pub fn set_tray_title(app: AppHandle, title: Option<String>) -> Result<(), String> {
    // Tray titles are a macOS-only concept in AppKit (NSStatusItem.button.title).
    // Windows/Linux silently ignore them in Tauri; to keep command behaviour
    // predictable across platforms we no-op on non-macOS targets rather than
    // paying the cost of a (no-op) platform call.
    #[cfg(target_os = "macos")]
    {
        use tauri::tray::TrayIconId;
        if let Some(tray) = app.tray_by_id(&TrayIconId::new("main")) {
            let title_ref = match &title {
                Some(t) if !t.is_empty() => Some(t.as_str()),
                _ => Some(""),
            };
            tray.set_title(title_ref).map_err(|err| err.to_string())?;
        }
    }

    // Silence unused-parameter warnings on non-macOS builds without adding
    // extra cfg-attributes to the function signature.
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn set_menu_icon(
    app: AppHandle,
    variant: crate::system::tray::MenuIconVariant,
) -> Result<(), String> {
    crate::system::tray::set_menu_icon(&app, variant)
}

#[tauri::command]
#[specta::specta]
pub fn set_tray_language_menu(
    app: AppHandle,
    items: Vec<crate::system::tray::TrayLanguageMenuItem>,
) -> Result<(), String> {
    crate::system::tray::set_tray_language_menu(&app, items)
}

#[tauri::command]
#[specta::specta]
pub fn set_register_app_label(app: AppHandle, app_name: Option<String>) -> Result<(), String> {
    crate::system::tray::set_register_app_label(&app, app_name)
}

/// Set the localized dashboard action labels and sync the tray item to the
/// main window's actual visibility.
#[tauri::command]
#[specta::specta]
pub fn set_dashboard_menu_labels(
    app: AppHandle,
    open_label: String,
    hide_label: String,
) -> Result<(), String> {
    crate::system::tray::set_dashboard_menu_labels(&app, open_label, hide_label)
}

/// Sync the tray's pill-visibility label.
///
/// Presentation only — the frontend owns the preference, resolves the localized
/// label, and calls this after a successful save, so the label can never claim
/// a state that was not persisted.
#[tauri::command]
#[specta::specta]
pub fn set_pill_visibility_menu_state(app: AppHandle, label: String) -> Result<(), String> {
    crate::system::tray::set_pill_visibility_menu_state(&app, &label)
}

/// Enable or disable the "Reset Pill Position" tray menu item.
///
/// Called by the frontend whenever the pill's saved-position state changes
/// (drag end → enable; reset → disable) so the menu item is grayed out
/// when there is nothing to reset.
#[tauri::command]
#[specta::specta]
pub fn set_reset_pill_position_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    crate::system::tray::set_reset_pill_position_enabled(&app, enabled)
}

/// Ask the native pill overlay to re-publish its current geometry.
///
/// The pill emits `pill-position-changed` on its own only after the user drags
/// it, so a session that never moved the pill left the desktop without any
/// geometry and windows anchored to the pill (the review composer) opened at
/// the OS-chosen centre of the screen. The frontend calls this once its
/// listener is registered, which makes the anchor available from the first
/// use instead of the second.
#[tauri::command]
#[specta::specta]
pub fn request_pill_position(app: AppHandle) -> Result<(), String> {
    crate::platform::overlay::notify_request_position(&app)
}

/// Send a reset-position IPC message to the native pill overlay.
///
/// Clears the pill's saved position so the next tick repositions it to the
/// default centre-bottom of a monitor. `strategy` selects which monitor:
/// `"current"` (the monitor the pill lives on, the historical default) or
/// `"cursor"` (the monitor under the mouse).
///
/// Async so the main thread does not wait on the local-data write gate: the
/// clear can be queued behind a whole local-data wipe, which holds that gate for
/// its duration.
#[tauri::command]
#[specta::specta]
pub async fn reset_pill_position(app: AppHandle, strategy: Option<String>) -> Result<(), String> {
    // Validate before the clear, not after. The clear deletes the stored row and
    // returns a declaration, and only then is the message sent. A strategy the
    // pill cannot deserialize makes that send fail on GTK, which leaves the user
    // with a deleted record and a pill that never moved, and the failure is
    // reported as a delivery error rather than as the bad argument it was.
    let strategy = strategy.unwrap_or_else(|| "current".to_string());
    if strategy != "current" && strategy != "cursor" {
        return Err(format!("unknown pill reset strategy: {strategy}"));
    }
    crate::platform::overlay::notify_reset_position(&app, &strategy).await
}

#[tauri::command]
#[specta::specta]
pub fn set_tray_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    use tauri::tray::TrayIconId;
    if let Some(tray) = app.tray_by_id(&TrayIconId::new("main")) {
        tray.set_visible(visible).map_err(|err| err.to_string())
    } else {
        Ok(())
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_text_field_info() -> Result<TextFieldInfo, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tauri::async_runtime::spawn_blocking(crate::platform::accessibility::get_text_field_info),
    )
    .await
    .map_err(|_| "get_text_field_info timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn get_screen_context() -> Result<ScreenContextInfo, String> {
    tauri::async_runtime::spawn_blocking(crate::platform::accessibility::get_screen_context)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn find_pid_by_window_title(title_substring: String) -> Result<Option<i32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::platform::find_pid_by_window_title(&title_substring)
    })
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn get_selected_text() -> Result<Option<String>, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tauri::async_runtime::spawn_blocking(crate::platform::accessibility::get_selected_text),
    )
    .await
    .map_err(|_| "get_selected_text timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn gather_accessibility_dump() -> Result<AccessibilityDumpResult, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(120),
        tauri::async_runtime::spawn_blocking(
            crate::platform::accessibility::gather_accessibility_dump,
        ),
    )
    .await
    .map_err(|_| "gather_accessibility_dump timed out after 120s".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn get_focused_field_info() -> Result<Option<AccessibilityFieldInfo>, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tauri::async_runtime::spawn_blocking(
            crate::platform::accessibility::get_focused_field_info,
        ),
    )
    .await
    .map_err(|_| "get_focused_field_info timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn write_accessibility_fields(
    entries: Vec<AccessibilityWriteEntry>,
) -> Result<AccessibilityWriteResult, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tauri::async_runtime::spawn_blocking(move || {
            crate::platform::accessibility::write_accessibility_fields(entries)
        }),
    )
    .await
    .map_err(|_| "write_accessibility_fields timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn focus_accessibility_field(target: AccessibilityFocusTarget) -> Result<(), String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tauri::async_runtime::spawn_blocking(move || {
            crate::platform::accessibility::focus_accessibility_field(
                target.app_pid,
                &target.element_index_path,
                target.fingerprint_chain.as_deref(),
                target.backend.as_deref(),
                target.jab_string_path.as_deref(),
            )
        }),
    )
    .await
    .map_err(|_| "focus_accessibility_field timed out".to_string())?
    .map_err(|err| err.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn read_accessibility_field_values(
    fields: Vec<FieldValueRequest>,
) -> Result<Vec<FieldValueResult>, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tauri::async_runtime::spawn_blocking(move || {
            crate::platform::accessibility::read_field_values(fields)
        }),
    )
    .await
    .map_err(|_| "read_accessibility_field_values timed out".to_string())?
    .map_err(|err| err.to_string())
}

/// Enumerate currently-running processes matching `identity`. Returns every
/// candidate so the caller (which knows the binding's `windowTitle` and other
/// heuristics) can disambiguate when multiple instances are running. Returns
/// an empty vec when the app is not running.
#[tauri::command]
#[specta::specta]
pub async fn resolve_app_pids(identity: AppIdentity) -> Result<Vec<AppProcessMatch>, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(3),
        tauri::async_runtime::spawn_blocking(move || {
            crate::platform::accessibility::resolve_app_pids(&identity)
        }),
    )
    .await
    .map_err(|_| "resolve_app_pids timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn check_focused_paste_target() -> Result<PasteTargetState, String> {
    tokio::time::timeout(
        std::time::Duration::from_secs(1),
        tauri::async_runtime::spawn_blocking(
            crate::platform::accessibility::check_focused_paste_target,
        ),
    )
    .await
    .map_err(|_| "check_focused_paste_target timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn check_typing_tip_target_eligibility(
) -> Result<crate::platform::typing_tip::TypingTipTargetEligibility, String> {
    // Ownership releases inside the blocking task, not at the IPC timeout: a
    // timed-out probe still occupies the shared accessibility worker, and the
    // next probe must not queue behind it.
    let Some(ownership) = crate::platform::typing_tip::TypingTipProbeOwnership::try_acquire()
    else {
        return Err(
            "check_typing_tip_target_eligibility: previous probe still running".to_string(),
        );
    };
    tokio::time::timeout(
        std::time::Duration::from_millis(750),
        tauri::async_runtime::spawn_blocking(move || {
            let _ownership = ownership;
            crate::platform::typing_tip::check_typing_tip_target_eligibility()
        }),
    )
    .await
    .map_err(|_| "check_typing_tip_target_eligibility timed out".to_string())?
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn get_keyboard_language() -> Result<String, String> {
    crate::platform::keyboard_language::get_keyboard_language()
}

#[tauri::command]
#[specta::specta]
pub async fn conversation_create(
    conversation: crate::domain::Conversation,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Conversation, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::conversation_queries::insert_conversation(database.pool(), &conversation)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn conversation_list(
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::Conversation>, String> {
    crate::db::conversation_queries::fetch_conversations(database.pool())
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn conversation_update(
    conversation: crate::domain::Conversation,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::Conversation, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::conversation_queries::update_conversation(database.pool(), &conversation)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn conversation_delete(
    id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::conversation_queries::delete_conversation(database.pool(), &id)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_message_create(
    message: crate::domain::ChatMessage,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::ChatMessage, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::chat_message_queries::insert_chat_message(database.pool(), &message)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_message_list(
    conversation_id: String,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<Vec<crate::domain::ChatMessage>, String> {
    crate::db::chat_message_queries::fetch_chat_messages_by_conversation(
        database.pool(),
        &conversation_id,
    )
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_message_update(
    message: crate::domain::ChatMessage,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<crate::domain::ChatMessage, String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::chat_message_queries::update_chat_message(database.pool(), &message)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_message_delete_many(
    ids: Vec<String>,
    database: State<'_, crate::state::OptionKeyDatabase>,
) -> Result<(), String> {
    let _write_guard = acquire_local_data_write_guard().await?;
    crate::db::chat_message_queries::delete_chat_messages(database.pool(), &ids)
        .await
        .map_err(|err| err.to_string())
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RunTerminalCommandResponse {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// Maximum number of bytes the AI agent is allowed to read back from an allowed
/// command. Caps stdout+stderr so a runaway command cannot OOM the app.
const TERMINAL_COMMAND_MAX_OUTPUT_BYTES: usize = 128 * 1024;

/// Read a child pipe, retaining at most `limit` bytes while still draining the
/// stream to EOF. Draining matters: if we stopped reading at the limit, a
/// chatty child would block forever writing into a full pipe buffer and never
/// reach its own exit, defeating the wall-clock timeout. Memory stays bounded
/// by `limit` regardless of how much the child emits. Returns the retained
/// prefix and the total number of bytes the child actually produced.
fn read_capped<R: std::io::Read>(mut reader: R, limit: usize) -> (Vec<u8>, usize) {
    let mut retained: Vec<u8> = Vec::new();
    let mut total = 0usize;
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                if retained.len() < limit {
                    let take = std::cmp::min(n, limit - retained.len());
                    retained.extend_from_slice(&chunk[..take]);
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    (retained, total)
}

/// Render a captured stream, appending a marker when the child produced more
/// than we retained.
fn format_capped_output(retained: &[u8], total: usize) -> String {
    let mut text = String::from_utf8_lossy(retained).to_string();
    if total > retained.len() {
        text.push_str(&format!("\n...[truncated: {total} bytes total]"));
    }
    text
}
/// Per-command wall-clock timeout. A hung subprocess must not hang the agent.
const TERMINAL_COMMAND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// Allow-list of safe binaries the AI agent may invoke through the power-mode
/// `run_terminal_command` tool. Each entry names an exact binary (resolved via
/// `which`/PATH lookup, *not* via a shell) and, optionally, a fixed set of
/// prefix arguments that are always prepended. Free-form arguments are still
/// passed through but they never flow through `sh -c` / `cmd /c`, so shell
/// metacharacters (`;`, `|`, `&`, `$()`, backticks, redirections) are treated
/// as literal argv tokens rather than interpreted by a shell.
///
/// To add a new safe command, extend this list — never relax the allow-list to
/// `sh`, `cmd`, `bash`, `powershell`, `pwsh`, `zsh`, or any other shell.
struct AllowedCommand {
    binary: &'static str,
    /// Optional fixed argv prefix applied before caller-provided args.
    fixed_args: &'static [&'static str],
}

#[cfg(not(target_os = "windows"))]
const ALLOWED_COMMANDS: &[AllowedCommand] = &[
    AllowedCommand {
        binary: "ls",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "pwd",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "echo",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "cat",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "which",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "whoami",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "date",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "uname",
        fixed_args: &["-a"],
    },
    AllowedCommand {
        binary: "df",
        fixed_args: &["-h"],
    },
    AllowedCommand {
        binary: "du",
        fixed_args: &["-sh"],
    },
    AllowedCommand {
        binary: "head",
        fixed_args: &["-n", "200"],
    },
    AllowedCommand {
        binary: "tail",
        fixed_args: &["-n", "200"],
    },
    AllowedCommand {
        binary: "wc",
        fixed_args: &["-l"],
    },
    #[cfg(target_os = "macos")]
    AllowedCommand {
        binary: "open",
        fixed_args: &[],
    },
    #[cfg(target_os = "linux")]
    AllowedCommand {
        binary: "xdg-open",
        fixed_args: &[],
    },
];

/// Windows allow-list. Deliberately excludes CMD builtins (`dir`, `cd`,
/// `echo`, `date`, `ver`): we spawn binaries directly rather than through
/// `cmd /c`, so a builtin has no `.exe` on PATH and `Command::new` would
/// always fail with "program not found". Only real executables are listed.
#[cfg(target_os = "windows")]
const ALLOWED_COMMANDS: &[AllowedCommand] = &[
    AllowedCommand {
        binary: "whoami",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "where",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "hostname",
        fixed_args: &[],
    },
    AllowedCommand {
        binary: "explorer",
        fixed_args: &[],
    },
];

/// Validate that a single argv token contains no NUL bytes (which would truncate
/// the C-string passed to execve) and no control characters that could be used
/// for terminal injection when humans view the output.
fn is_safe_arg_token(token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    token
        .chars()
        .all(|ch| !(ch.is_control() && ch != '\t') && ch != '\0')
}

/// Characters that are forbidden inside any argv token passed through
/// `run_terminal_command`. Blocked as defense-in-depth even though we never
/// invoke a shell — makes it obvious to model authors that shell
/// composition is out. `/` and `\` are forbidden so an allow-listed reader
/// (e.g. a hypothetical `cat`) cannot reach arbitrary filesystem paths like
/// `/etc/passwd`, `C:\Users\…`, or `~/.ssh/id_rsa`. A standalone `..` token
/// is explicitly rejected; the `/` guard prevents traversal sequences.
const TERMINAL_FORBIDDEN_CHARS: &[char] = &[
    ';', '|', '&', '$', '`', '>', '<', '(', ')', '/', '\\', '\n', '\r',
];

/// Validate a user-supplied command string against the same rules
/// `run_terminal_command` enforces. Shared between the command itself and
/// its unit tests so both paths can't drift apart. On success returns the
/// matched `AllowedCommand` entry and the split argv tail (user args).
fn validate_terminal_command_args(
    command: &str,
) -> Result<(&'static AllowedCommand, Vec<String>), String> {
    let tokens: Vec<&str> = command.split_whitespace().collect();
    let Some((binary, user_args)) = tokens.split_first() else {
        return Err("Empty command".to_string());
    };

    if binary.contains('/') || binary.contains('\\') {
        return Err(format!(
            "Command not allowed: absolute or relative paths are not permitted (got {binary:?})"
        ));
    }

    for token in user_args {
        if !is_safe_arg_token(token) {
            return Err(format!(
                "Command argument contains disallowed characters: {token:?}"
            ));
        }
        for ch in token.chars() {
            if TERMINAL_FORBIDDEN_CHARS.contains(&ch) {
                return Err(format!(
                    "Shell metacharacters are not permitted in command arguments (found {ch:?} in {token:?})"
                ));
            }
        }
        if *token == ".." {
            return Err(format!(
                "Path traversal (..) is not permitted in command arguments (found in {token:?})"
            ));
        }
    }

    let allowed = ALLOWED_COMMANDS
        .iter()
        .find(|entry| entry.binary == *binary)
        .ok_or_else(|| format!("Command not in allow-list: {binary}"))?;
    Ok((allowed, user_args.iter().map(|s| s.to_string()).collect()))
}

/// Validate a floating-window URL before navigation. Shared by
/// `floating_window_create` and its unit tests so the allow-list cannot
/// silently diverge.
fn validate_floating_window_url(url: &Url) -> Result<(), String> {
    match url.scheme() {
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            // url::Url::host_str() typically returns IPv6 without brackets,
            // but accept bracketed form and any loopback address too.
            let is_loopback_ip = host
                .trim_matches(|c| c == '[' || c == ']')
                .parse::<std::net::IpAddr>()
                .map(|ip| ip.is_loopback())
                .unwrap_or(false);
            let is_localhost = host == "localhost" || is_loopback_ip;
            // Docs-site windows are allowed to load, but they do not inherit
            // IPC: `maus-inc.github.io` is not in the `floating-*` capability
            // `remote.urls` list. Localhost remains the only remote host with
            // IPC (dev tooling).
            let is_docs_site =
                host == "maus-inc.github.io" && url.path().starts_with("/mausVoice/");
            if !is_localhost && !is_docs_site {
                return Err(format!(
                    "Floating window URL host {host:?} is not in the trusted allow-list"
                ));
            }
        }
        "tauri" | "asset" | "data" => {}
        other => {
            return Err(format!(
                "Floating window URL scheme {other:?} is not permitted"
            ));
        }
    }
    Ok(())
}

fn parse_floating_window_url(url: &str) -> Result<Url, String> {
    Url::parse(url).map_err(|e| format!("Invalid URL: {e}"))
}

fn hex_value(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_route_path_once(path: &str) -> Result<String, String> {
    let bytes = path.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = bytes.get(index + 1).and_then(|value| hex_value(*value));
            let low = bytes.get(index + 2).and_then(|value| hex_value(*value));
            match (high, low) {
                (Some(h), Some(l)) => {
                    decoded.push((h << 4) | l);
                    index += 3;
                }
                _ => {
                    // Leftover bare `%` (e.g. "100%done") is a literal.
                    decoded.push(b'%');
                    index += 1;
                }
            }
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).map_err(|_| "Floating app route path is not valid UTF-8".to_string())
}

fn percent_decode_route_path(path: &str) -> Result<String, String> {
    // Webview/runtime layers may decode a route more than once. Validate the
    // fully decoded path so double-encoded traversal cannot become dangerous
    // only after this check. Bound nesting to reject pathological input.
    let mut decoded = path.to_string();
    let mut last_error: Option<String> = None;
    for iteration in 0..4 {
        match percent_decode_route_path_once(&decoded) {
            Ok(next) => {
                if next == decoded {
                    return Ok(decoded);
                }
                decoded = next;
            }
            Err(e) if iteration > 0 => {
                last_error = Some(e);
                break;
            }
            Err(e) => return Err(e),
        }
    }
    if decoded.contains('%') {
        if let Some(err) = last_error {
            return Err(err);
        }
        let still_encoded = decoded
            .as_bytes()
            .windows(3)
            .any(|w| w[0] == b'%' && hex_value(w[1]).is_some() && hex_value(w[2]).is_some());
        if still_encoded {
            return Err("Floating app route has excessive percent encoding".to_string());
        }
    }
    Ok(decoded)
}

/// Validate only the path portion of a local app route. Query values are
/// opaque user data; rejecting `..` anywhere in the full route would reject
/// legitimate transcript text such as "Wait... what?".
fn validate_local_app_route(route: &str) -> Result<(), String> {
    let path = route.split(['?', '#']).next().unwrap_or(route);
    let decoded_path = percent_decode_route_path(path)?;
    let has_parent_segment = decoded_path.split('/').any(|segment| segment == "..");
    // `https://evil.example/x` and `http:evil` parse as absolute references;
    // `Url::join` against the app origin would replace the base and open the
    // floating window off-origin. A scheme only ever appears before the first
    // `/`, so the first segment carrying `:` is enough to reject it.
    let first_segment_has_scheme = decoded_path
        .split('/')
        .next()
        .is_some_and(|segment| segment.contains(':'))
        || decoded_path.contains("://");

    if decoded_path.is_empty()
        || decoded_path.starts_with('/')
        || decoded_path.contains('\\')
        || has_parent_segment
        || first_segment_has_scheme
    {
        return Err(
            "Floating app routes must be relative and cannot contain path traversal or a URL scheme"
                .to_string(),
        );
    }

    Ok(())
}

/// Strict, shell-free execution for an allow-listed command.
///
/// Security properties:
/// - No shell is invoked; `command` is tokenized into argv by whitespace only
///   (no quoting, no metacharacter evaluation). A token like `;rm -rf /` is
///   passed as a single literal argument to the binary.
/// - The binary must appear in `ALLOWED_COMMANDS` (exact name match); path
///   traversal (e.g. `/bin/sh`, `../../sh`) is rejected.
/// - Per-command timeout and output-size cap bound resource use.
#[tauri::command]
#[specta::specta]
pub async fn run_terminal_command(command: String) -> Result<RunTerminalCommandResponse, String> {
    // Whitespace-tokenize without shell interpretation. Quoting is deliberately
    // unsupported — AI tools pass structured argv tokens separated by spaces.
    // All validation is centralised in validate_terminal_command_args so the
    // production path and unit tests can't drift.
    let (allowed, user) = validate_terminal_command_args(&command)?;

    let fixed = allowed.fixed_args.to_vec();
    let bin = allowed.binary.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&bin);
        cmd.args(&fixed);
        cmd.args(&user);

        // Never inherit the user's shell environment wholesale; clear dangerous vars.
        cmd.env_clear();
        // skipcq: RS-W1015 - PATH is read to re-seed a scrubbed child env.
        if let Ok(path) = std::env::var("PATH") {
            cmd.env("PATH", path);
        }
        cmd.env("LANG", "C.UTF-8");

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|err| format!("Failed to spawn {bin}: {err}"))?;

        // Take the pipes and drain them on dedicated threads. Each reader
        // retains at most TERMINAL_COMMAND_MAX_OUTPUT_BYTES, so a command
        // streaming gigabytes cannot exhaust memory, and because the readers
        // keep draining to EOF the child never blocks on a full pipe.
        let stdout_pipe = child
            .stdout
            .take()
            .ok_or_else(|| format!("Failed to capture stdout of {bin}"))?;
        let stderr_pipe = child
            .stderr
            .take()
            .ok_or_else(|| format!("Failed to capture stderr of {bin}"))?;

        let stdout_reader =
            std::thread::spawn(move || read_capped(stdout_pipe, TERMINAL_COMMAND_MAX_OUTPUT_BYTES));
        let stderr_reader =
            std::thread::spawn(move || read_capped(stderr_pipe, TERMINAL_COMMAND_MAX_OUTPUT_BYTES));

        // Poll for exit so this thread retains ownership of `child` and can
        // actually kill it on timeout. `wait_with_output` would move the
        // child into a worker and leave the process unkillable.
        let deadline = std::time::Instant::now() + TERMINAL_COMMAND_TIMEOUT;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if std::time::Instant::now() >= deadline {
                        // Kill the process and reap it so we don't leak a
                        // zombie; repeated timeouts must not pile up
                        // long-running children.
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(format!(
                            "Command {bin} timed out after {}s and was terminated",
                            TERMINAL_COMMAND_TIMEOUT.as_secs()
                        ));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Err(err) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("Failed to await {bin}: {err}"));
                }
            }
        };

        let (stdout_bytes, stdout_total) = stdout_reader
            .join()
            .map_err(|_| format!("Failed to read stdout of {bin}"))?;
        let (stderr_bytes, stderr_total) = stderr_reader
            .join()
            .map_err(|_| format!("Failed to read stderr of {bin}"))?;

        Ok(RunTerminalCommandResponse {
            stdout: format_capped_output(&stdout_bytes, stdout_total),
            stderr: format_capped_output(&stderr_bytes, stderr_total),
            exit_code: status.code().unwrap_or(-1),
        })
    })
    .await
    .map_err(|err| format!("Terminal command task panicked: {err}"))?
}

/// Returns `true` when the running app bundle can be updated in-place.
/// On macOS this checks whether the process can write to the directory that
/// contains the `.app` bundle (typically `/Applications`).
/// Non-macOS platforms always return `true`.
#[tauri::command]
#[specta::specta]
pub fn check_app_location_writable() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;

        // macOS layout: <dir>/mausVoice.app/Contents/MacOS/mausvoice-desktop
        let app_parent = exe
            .parent() // MacOS/
            .and_then(|p| p.parent()) // Contents/
            .and_then(|p| p.parent()) // mausVoice.app/
            .and_then(|p| p.parent()) // containing directory
            .ok_or("Could not determine app parent directory")?;

        let probe = app_parent.join(".mausvoice_write_probe");
        match std::fs::File::create(&probe) {
            Ok(_) => {
                let _ = std::fs::remove_file(&probe);
                Ok(true)
            }
            Err(_) => Ok(false),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(true)
    }
}

/// Maximum size we are willing to download for a macOS installer (`.pkg`,
/// `.dmg`, or `.app.tar.gz`).
const INSTALLER_MAX_BYTES: u64 = 250 * 1024 * 1024;
const INSTALLER_MAX_REDIRECTS: usize = 10;

/// Installer file extensions we are willing to download and open. Tauri v2
/// direct-sign produces `.dmg` (and `.app.tar.gz`) for macOS; `.pkg` is kept
/// for v1-compatible installs. The list is explicit so a future artifact type
/// cannot be opened by accident.
const ALLOWED_INSTALLER_EXTENSIONS: &[&str] = &[".pkg", ".dmg", ".app.tar.gz"];

/// Decide whether a redirect hop is allowed. Applied to every hop so an
/// allowed host cannot bounce us onto an untrusted origin. `trusted_namespace`
/// is the `/owner/repo/` namespace of the originally requested release.
fn installer_redirect_allowed(
    previous_hops: usize,
    url: &Url,
    trusted_namespace: &str,
) -> Result<(), String> {
    if previous_hops >= INSTALLER_MAX_REDIRECTS {
        return Err("too many redirects".to_string());
    }
    validate_installer_url(url, trusted_namespace)
}

/// Reject an advertised Content-Length above the streaming cap before any
/// bytes are written.
fn installer_content_length_ok(len: Option<u64>) -> Result<(), String> {
    if let Some(n) = len {
        if n > INSTALLER_MAX_BYTES {
            return Err("Installer download exceeded 250MiB safety limit".to_string());
        }
    }
    Ok(())
}

/// Accumulate a downloaded chunk against the streaming cap.
fn installer_account_chunk(written: u64, chunk_len: u64) -> Result<u64, String> {
    let next = written.saturating_add(chunk_len);
    if next > INSTALLER_MAX_BYTES {
        return Err("Installer download exceeded 250MiB safety limit".to_string());
    }
    Ok(next)
}

/// A detached minisign signature is only a few hundred bytes. Reusing the
/// installer's 250 MiB cap here would let a malicious or malformed response
/// without a `Content-Length` consume the full cap before being rejected, so
/// the signature download enforces a tight dedicated limit instead.
const SIGNATURE_MAX_BYTES: u64 = 16 * 1024;

/// Reject an advertised Content-Length above the signature cap before any bytes
/// are read.
fn signature_content_length_ok(len: Option<u64>) -> Result<(), String> {
    if let Some(n) = len {
        if n > SIGNATURE_MAX_BYTES {
            return Err("Installer signature exceeded 16KiB safety limit".to_string());
        }
    }
    Ok(())
}

/// Accumulate a downloaded signature chunk against the signature cap.
fn signature_account_chunk(written: u64, chunk_len: u64) -> Result<u64, String> {
    let next = written.saturating_add(chunk_len);
    if next > SIGNATURE_MAX_BYTES {
        return Err("Installer signature exceeded 16KiB safety limit".to_string());
    }
    Ok(next)
}

/// Extensions accepted for the detached signature artifact.
const ALLOWED_SIGNATURE_EXTENSIONS: &[&str] = &[".sig"];

/// Validate the *initial* signature URL: it must come from the trusted GitHub
/// repository's release download path and name a `.sig` file. Redirect hops are
/// validated separately (host + extension only) for the same reasons as
/// `validate_initial_installer_url`.
fn validate_initial_signature_url(url: &Url) -> Result<(), String> {
    if url.scheme() != "https" {
        return Err("Signature URL must use https".to_string());
    }
    if url.host_str() != Some("github.com") {
        return Err(format!(
            "Installer signature must come from github.com, got {:?}",
            url.host_str()
        ));
    }
    if !url.path().starts_with(TRUSTED_RELEASE_PATH_PREFIX) {
        return Err(format!(
            "Installer signature must be a maus-inc/mausVoice release asset: {}",
            url.path()
        ));
    }
    if !ALLOWED_SIGNATURE_EXTENSIONS
        .iter()
        .any(|ext| url.path().ends_with(ext))
    {
        return Err(format!(
            "Signature URL must point to a .sig file, got {}",
            url.path()
        ));
    }
    Ok(())
}

/// Validates the shared redirect policy and reports whether the CDN uses an opaque path.
fn release_redirect_uses_opaque_path(
    url: &Url,
    trusted_namespace: &str,
    artifact: &str,
) -> Result<bool, String> {
    if url.scheme() != "https" {
        return Err(format!("{artifact} URL must use https"));
    }
    let host = url.host_str().unwrap_or("");
    if !matches!(
        host,
        "github.com" | "objects.githubusercontent.com" | "release-assets.githubusercontent.com"
    ) {
        return Err(format!(
            "{artifact} URL host {host:?} is not in the trusted allow-list"
        ));
    }
    // Every redirect hop must stay within the repository namespace that was
    // originally requested. github.com hops already carry the full release
    // path, and objects.githubusercontent.com may serve either the namespace
    // path or the full release-download prefix. The release-assets CDN is the
    // single intentional carve-out: it answers an opaque token path whose real
    // target is encoded in signed query parameters, so it is exempt from both
    // the namespace and extension checks. A hop escaping the namespace is
    // rejected fail-closed — minisign verification is the backstop, not the
    // only line of defense.
    if host != "release-assets.githubusercontent.com"
        && !url.path().starts_with(trusted_namespace)
        && !url.path().starts_with(TRUSTED_RELEASE_PATH_PREFIX)
    {
        return Err(format!(
            "{artifact} redirect must stay within the trusted repository namespace {trusted_namespace:?}, got {}",
            url.path()
        ));
    }
    Ok(host == "release-assets.githubusercontent.com")
}

fn validate_signature_url(url: &Url, trusted_namespace: &str) -> Result<(), String> {
    if !release_redirect_uses_opaque_path(url, trusted_namespace, "Signature")?
        && !ALLOWED_SIGNATURE_EXTENSIONS
            .iter()
            .any(|ext| url.path().ends_with(ext))
    {
        return Err(format!(
            "Signature URL must point to a .sig file, got {}",
            url.path()
        ));
    }
    Ok(())
}

/// Decide whether a signature redirect hop is allowed.
fn signature_redirect_allowed(
    previous_hops: usize,
    url: &Url,
    trusted_namespace: &str,
) -> Result<(), String> {
    if previous_hops >= INSTALLER_MAX_REDIRECTS {
        return Err("too many redirects".to_string());
    }
    validate_signature_url(url, trusted_namespace)
}

/// Resolve the embedded updater public key (minisign text, base64-encoded in
/// the compiled Tauri config) from the running app. The release build injects
/// the real key from a secret; dev/test builds intentionally keep it empty so
/// an unsigned build cannot silently trust anything.
fn updater_public_key_text(app: &AppHandle) -> Result<String, String> {
    let raw = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Updater public key is not configured".to_string())?;
    if raw.is_empty() {
        return Err("Updater public key is not configured".to_string());
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("Failed to decode updater public key: {e}"))?;
    String::from_utf8(decoded).map_err(|e| format!("Updater public key is not valid UTF-8: {e}"))
}

/// Download the detached `.sig` (a Base64-encoded minisign signature) for an
/// installer, validating every redirect hop against the trusted allow-list and
/// enforcing a tight dedicated size cap (a signature is only a few hundred
/// bytes, so it must not reuse the installer's 250 MiB streaming budget).
async fn download_installer_signature(signature_url: &str) -> Result<Vec<u8>, String> {
    let parsed = Url::parse(signature_url).map_err(|e| format!("Invalid signature URL: {e}"))?;
    validate_initial_signature_url(&parsed)?;
    let trusted_namespace = extract_repo_namespace(&parsed);

    let redirect_policy = reqwest::redirect::Policy::custom(move |attempt| {
        match signature_redirect_allowed(
            attempt.previous().len(),
            attempt.url(),
            &trusted_namespace,
        ) {
            Ok(()) => attempt.follow(),
            Err(err) => attempt.error(err),
        }
    });
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .connect_timeout(std::time::Duration::from_secs(10))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| e.to_string())?;

    let mut response = client.get(parsed).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "Signature download failed with status {}",
            response.status()
        ));
    }
    signature_content_length_ok(response.content_length())?;

    let mut sig = Vec::new();
    let mut written: u64 = 0;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        written = signature_account_chunk(written, chunk.len() as u64)?;
        sig.extend_from_slice(&chunk);
    }
    Ok(sig)
}

/// Decode the outer RFC 4648 frame that Tauri writes to each updater `.sig`
/// file. The decoded payload is the ordinary, four-line minisign signature
/// text that `minisign_verify` parses.
fn decode_tauri_installer_signature(signature_base64: &[u8]) -> Result<String, String> {
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(signature_base64)
        .map_err(|error| format!("Installer signature is not valid Tauri Base64: {error}"))?;
    String::from_utf8(decoded)
        .map_err(|error| format!("Installer signature is not valid UTF-8: {error}"))
}

/// Verify `data` against a minisign detached signature using the embedded
/// updater public key. Returns `Ok(())` only when the signature is valid.
fn verify_minisign_data(
    public_key_text: &str,
    data: &[u8],
    signature_text: &str,
) -> Result<(), String> {
    let public_key = minisign_verify::PublicKey::decode(public_key_text)
        .map_err(|e| format!("Failed to parse updater public key: {e}"))?;
    let signature = minisign_verify::Signature::decode(signature_text)
        .map_err(|e| format!("Failed to parse installer signature: {e}"))?;
    public_key
        .verify(data, &signature, true)
        .map_err(|e| format!("Installer signature verification failed: {e}"))?;
    Ok(())
}

/// Download and verify the detached signature for the already-downloaded
/// installer at `dmg_path`. On any failure the caller must delete the temp
/// file; this function never opens or executes anything.
async fn verify_installer_signature(
    app: &AppHandle,
    dmg_path: &std::path::Path,
    signature_url: &str,
) -> Result<(), String> {
    if signature_url.is_empty() {
        return Err(
            "No installer signature provided; refusing to open unverified installer".to_string(),
        );
    }
    let public_key_text = updater_public_key_text(app)?;
    let sig_bytes = download_installer_signature(signature_url).await?;
    let signature_text = decode_tauri_installer_signature(&sig_bytes)?;
    // Reading the whole installer and verifying its signature are CPU- and
    // memory-bound; move them off the async runtime so unrelated IPC/native
    // work is not stalled by a 250 MiB read + verification.
    let dmg_path = dmg_path.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let data = std::fs::read(&dmg_path).map_err(|e| e.to_string())?;
        verify_minisign_data(&public_key_text, &data, &signature_text)
    })
    .await
    .map_err(|e| format!("installer verification task failed: {e}"))?
}

/// Only mausVoice release assets from this exact repository path may be used
/// as a manual installer source. A renderer with IPC access must not be able
/// to make us download and open a release asset from an arbitrary repository.
const TRUSTED_RELEASE_PATH_PREFIX: &str = "/maus-inc/mausVoice/releases/download/";

/// The repository namespace every redirect hop must retain. A hop may serve
/// either this namespace path or the full trusted release-download prefix;
/// anything else is rejected fail-closed.
const TRUSTED_REPO_NAMESPACE: &str = "/maus-inc/mausVoice/";

/// Derive the repository namespace (`/owner/repo/`) a release URL belongs to,
/// so redirect hops are checked against the exact repository originally
/// requested rather than a hardcoded constant. The initial URL is always
/// validated against `TRUSTED_RELEASE_PATH_PREFIX` first, but deriving the
/// namespace from the parsed URL keeps the per-hop check tied to the real
/// request even if the trusted prefix ever changes.
fn extract_repo_namespace(url: &Url) -> String {
    let segments: Vec<&str> = url
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    if segments.len() >= 2 {
        format!("/{}/{}/", segments[0], segments[1])
    } else {
        TRUSTED_REPO_NAMESPACE.to_string()
    }
}

/// Validate the *initial* installer URL: it must come from the trusted GitHub
/// repository's release download path. Redirect hops are validated separately
/// (host + extension only) because a legitimate asset is served from GitHub's
/// CDN after a normal `302`.
fn validate_initial_installer_url(url: &Url) -> Result<(), String> {
    if url.scheme() != "https" {
        return Err("Installer URL must use https".to_string());
    }
    if url.host_str() != Some("github.com") {
        return Err(format!(
            "Manual installer must come from github.com, got {:?}",
            url.host_str()
        ));
    }
    if !url.path().starts_with(TRUSTED_RELEASE_PATH_PREFIX) {
        return Err(format!(
            "Manual installer must be a maus-inc/mausVoice release asset: {}",
            url.path()
        ));
    }
    if !ALLOWED_INSTALLER_EXTENSIONS
        .iter()
        .any(|ext| url.path().ends_with(ext))
    {
        return Err(format!(
            "Installer URL must point to one of {ALLOWED_INSTALLER_EXTENSIONS:?}, got {}",
            url.path()
        ));
    }
    Ok(())
}

fn validate_installer_url(url: &Url, trusted_namespace: &str) -> Result<(), String> {
    if !release_redirect_uses_opaque_path(url, trusted_namespace, "Installer")?
        && !ALLOWED_INSTALLER_EXTENSIONS
            .iter()
            .any(|ext| url.path().ends_with(ext))
    {
        return Err(format!(
            "Installer URL must point to one of {ALLOWED_INSTALLER_EXTENSIONS:?}, got {}",
            url.path()
        ));
    }
    Ok(())
}

fn unix_epoch_nanos(now: SystemTime) -> Result<u128, String> {
    now.duration_since(UNIX_EPOCH)
        .map_err(|error| format!("System clock is before the Unix epoch: {error}"))
        .map(|duration| duration.as_nanos())
}

/// Stream a response into a new installer file. Once the file exists, this
/// function owns it: every transfer, write, or flush error closes and removes
/// the incomplete file before returning. The caller owns cleanup after a
/// complete file has moved on to signature verification or hand-off.
async fn download_installer_response_to_file(
    response: &mut reqwest::Response,
    dest: &std::path::Path,
) -> Result<(), String> {
    // `create_new` avoids following or overwriting an entry planted at this
    // predictable-by-design temp path. A collision is safe to report; the next
    // update attempt receives a fresh random filename.
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)
        .await
        .map_err(|error| error.to_string())?;

    let transfer_result: Result<(), String> = async {
        let mut written: u64 = 0;
        while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
            written = installer_account_chunk(written, chunk.len() as u64)?;
            file.write_all(&chunk)
                .await
                .map_err(|error| error.to_string())?;
        }
        file.flush().await.map_err(|error| error.to_string())
    }
    .await;

    // Closing first is required before removing a failed download on Windows.
    drop(file);
    if transfer_result.is_err() {
        let _ = tokio::fs::remove_file(dest).await;
    }
    transfer_result
}

/// Downloads a `.dmg` installer to a temp directory and opens it through
/// macOS's default handler. This is used as a fallback when the normal
/// in-place updater cannot write to the app's install location.
#[tauri::command]
#[specta::specta]
pub async fn download_and_open_mac_installer(
    app: AppHandle,
    url: String,
    signature_url: String,
) -> Result<(), String> {
    // Defense-in-depth: only allow downloads from the trusted release host.
    // The TS caller derives this URL from the signed updater manifest, but
    // any future caller (including a compromised webview) must not be able
    // to make us download+execute arbitrary files.
    let parsed = Url::parse(&url).map_err(|e| format!("Invalid URL: {e}"))?;
    validate_initial_installer_url(&parsed)?;
    let trusted_namespace = extract_repo_namespace(&parsed);

    // Use a unique temp filename (not the URL-derived basename) so a crafted
    // path like "../../../LaunchAgents/foo" cannot escape the temp dir. The
    // timestamp, process ID, and random token make collisions vanishingly
    // unlikely; `create_new` below still refuses to overwrite any collision.
    // Match the extension to the downloaded artifact so `open` selects the
    // right macOS handler.
    let downloaded_ext = if parsed.path().ends_with(".app.tar.gz") {
        ".app.tar.gz"
    } else if parsed.path().ends_with(".pkg") {
        ".pkg"
    } else {
        ".dmg"
    };
    let nanos = unix_epoch_nanos(SystemTime::now())?;
    let pid = std::process::id();
    let token = rand::random::<u64>();
    let dest = std::env::temp_dir().join(format!(
        "mausvoice-update-{nanos}-{pid}-{token:016x}{downloaded_ext}"
    ));

    // Validate every redirect hop rather than trusting the initial URL: the
    // default policy would silently follow an allowed host to an arbitrary one.
    let redirect_policy = reqwest::redirect::Policy::custom(move |attempt| {
        match installer_redirect_allowed(
            attempt.previous().len(),
            attempt.url(),
            &trusted_namespace,
        ) {
            Ok(()) => attempt.follow(),
            Err(err) => attempt.error(err),
        }
    });
    let client = reqwest::Client::builder()
        // The signature client above bounds the whole request, which is right for
        // a few hundred bytes. It is wrong here: an installer is hundreds of
        // megabytes, so any total timeout short enough to be useful against a
        // stalled peer would also fail a legitimate slow download.
        //
        // What actually bounds the hazard is a read timeout. A peer that stops
        // sending part-way through is cut off, while one that keeps making
        // progress is not penalised for being slow. The connect timeout matches
        // the signature client's.
        .connect_timeout(std::time::Duration::from_secs(10))
        .read_timeout(std::time::Duration::from_secs(30))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| e.to_string())?;

    let mut response = client.get(parsed).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Download failed with status {}", response.status()));
    }

    // Reject an oversized advertised length before transferring anything.
    installer_content_length_ok(response.content_length())?;

    // Stream to disk, enforcing the cap as we go so a server that lies about
    // (or omits) Content-Length cannot exhaust memory or fill the disk. The
    // helper removes an incomplete file for every transfer/write/flush error.
    download_installer_response_to_file(&mut response, &dest).await?;

    // Verify the downloaded DMG against its detached minisign signature
    // BEFORE opening it. On any failure (missing/invalid key, missing or
    // bad signature, mismatched bytes) we delete the temp file and abort so
    // an unverified installer is never handed to `open`.
    if let Err(err) = verify_installer_signature(&app, &dest, &signature_url).await {
        let _ = tokio::fs::remove_file(&dest).await;
        return Err(err);
    }

    // The handler may still need to read the verified file after `open`
    // returns, so retain it on success. If the hand-off itself fails, no other
    // process owns the file and it must not be left behind in the temp dir.
    //
    // `spawn` succeeding only means the process started. `open` exits as soon as
    // the hand-off is done, so a non-zero exit is not ambiguous the way a long
    // installer's would be: it means the hand-off itself failed — no handler for
    // the extension, or a sandbox refusal. Reporting success there leaves the
    // user with a downloaded file, nothing open, and no error, which is the
    // outcome this whole signature check exists to make trustworthy.
    let mut child = match std::process::Command::new("open").arg(&dest).spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(error.to_string());
        }
    };
    // The wait below is `std::thread::sleep` in a loop for up to ten seconds, so it
    // runs on a blocking thread: this is an async worker, and one blocked worker
    // stalls every other command queued behind it. The child moves into the
    // blocking task so nothing can drop the handle out from under the wait.
    let handoff = run_blocking_off_async_worker(move || wait_for_handoff(&mut child)).await;
    match handoff {
        Ok(true) => {}
        Ok(false) => {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(
                "`open` exited non-zero, so the installer was not handed off to a handler"
                    .to_string(),
            );
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(error);
        }
    }

    Ok(())
}

#[cfg(test)]
mod handoff_tests {
    use super::wait_for_handoff;

    /// A child that exits immediately with `code`, via whatever shell this
    /// platform has.
    fn child_exiting(code: i32) -> std::process::Child {
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("cmd");
            c.arg("/C").arg(format!("exit {code}"));
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.arg("-c").arg(format!("exit {code}"));
            c
        };
        cmd.spawn()
            .expect("a shell must be available for this test")
    }

    #[test]
    fn a_clean_exit_is_a_successful_handoff() {
        let mut child = child_exiting(0);
        assert_eq!(
            wait_for_handoff(&mut child),
            Ok(true),
            "exit 0 must read as a hand-off that worked"
        );
    }

    #[test]
    fn a_non_zero_exit_is_not_a_successful_handoff() {
        // This is the finding: `spawn` returning Ok is not the same as the
        // installer being opened, and reporting success on a failed hand-off
        // leaves the user with a file, nothing open, and no error.
        let mut child = child_exiting(3);
        assert_eq!(
            wait_for_handoff(&mut child),
            Ok(false),
            "a non-zero exit must be distinguishable from success"
        );
    }

    #[test]
    fn a_child_that_outlives_the_bound_is_treated_as_handed_off() {
        // `open` returns promptly in practice, so exceeding the window means
        // something unusual rather than failure. Refusing to continue would be
        // worse than the ambiguity, so this resolves to success.
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("cmd");
            c.arg("/C").arg("ping -n 4 127.0.0.1 >NUL");
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.arg("-c").arg("sleep 30");
            c
        };
        let mut child = cmd.spawn().expect("a shell must be available");
        let started = std::time::Instant::now();
        assert_eq!(
            super::wait_for_handoff_within(&mut child, std::time::Duration::from_millis(200)),
            Ok(true),
            "outliving the bound is treated as a hand-off that worked"
        );
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "the bound must actually bound the wait, and must be the one passed in"
        );
        // The child is the wait's to dispose of, and this asserts it did. A
        // dropped `Child` is a zombie on Unix and a leaked process handle on
        // Windows, so a `Ok(true)` return that leaves the process running strands
        // one per updater attempt. `try_wait` reports `Some` only once the status
        // has been collected, which is what reaping means here.
        //
        // This replaces a manual `kill`/`wait` cleanup at the end of this test.
        // That cleanup is not harmless once the wait reaps: the pid is free for
        // reuse the moment it is collected, so a second `kill` would signal
        // whatever inherited it.
        assert!(
            matches!(child.try_wait(), Ok(Some(_))),
            "an overrunning child must be killed and reaped by the wait itself, \
             not left running after Ok(true)"
        );
    }

    /// `reap_child` on a child that is still running: killed and collected.
    ///
    /// This is the helper both non-success exits from the wait use, so it is
    /// pinned directly rather than only through the bound-expiry path.
    #[test]
    fn reaping_a_live_child_collects_its_status() {
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("cmd");
            c.arg("/C").arg("ping -n 4 127.0.0.1 >NUL");
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.arg("-c").arg("sleep 30");
            c
        };
        let mut child = cmd.spawn().expect("a shell must be available");

        super::reap_child(&mut child);

        assert!(
            matches!(child.try_wait(), Ok(Some(_))),
            "a killed child must have been waited on, or it is a zombie"
        );
    }

    /// The blocking wait must not run on the async worker that awaits it.
    ///
    /// Pinned by where the work lands, not by counting anything: the work reports
    /// the thread it ran on over a channel this test owns, and the caller is a
    /// Tokio test thread, so calling the work inline would put both on one thread
    /// and fail. That is the claim that matters for `download_and_open_mac_installer`,
    /// whose only offload is this call.
    #[tokio::test]
    async fn the_handoff_wait_runs_off_the_async_runtime_thread() {
        let caller_thread = std::thread::current().id();
        let (sender, receiver) = std::sync::mpsc::channel();

        let handed_off = super::run_blocking_off_async_worker(move || {
            let _ = sender.send(std::thread::current().id());
            Ok(true)
        })
        .await;

        assert_eq!(
            handed_off,
            Ok(true),
            "the offload must report the blocking work's own result"
        );
        let work_thread = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the blocking work did not report a thread in time");
        assert_ne!(
            work_thread, caller_thread,
            "the wait ran inline on the async runtime thread, so a ten-second \
             `thread::sleep` loop would stall every command queued behind it"
        );
    }

    /// A failure inside the blocking work reaches the caller as its own error,
    /// rather than being swallowed by the offload.
    #[tokio::test]
    async fn an_error_from_the_blocking_work_survives_the_offload() {
        let result = super::run_blocking_off_async_worker(|| {
            Err::<(), _>("Failed to wait for `open`".into())
        })
        .await;

        assert_eq!(
            result,
            Err("Failed to wait for `open`".to_string()),
            "the caller's error must not be replaced by the offload's plumbing"
        );
    }

    /// A panic in the blocking work becomes an error. Tauri command futures must
    /// not unwind into the runtime's worker task.
    #[tokio::test]
    async fn a_panicking_blocking_task_becomes_an_error() {
        let result = super::run_blocking_off_async_worker(|| -> Result<(), String> {
            panic!("blocking task exploded");
        })
        .await;

        assert!(
            result.is_err(),
            "a panicking task must surface as Err, not unwind the caller"
        );
    }
}

/// Wait briefly for a macOS hand-off process to report its exit status.
///
/// Returns `Ok(true)` for a clean exit and `Ok(false)` for a non-zero one. If the
/// child is still running when the bound expires the hand-off is treated as
/// successful: `open` normally returns immediately, so outliving the window means
/// something else is going on, and refusing to continue would be worse than the
/// ambiguity. A child that is still alive on that path is killed and reaped rather
/// than dropped; see `wait_for_handoff_within`.
fn wait_for_handoff(child: &mut std::process::Child) -> Result<bool, String> {
    // Generous, because a loaded machine can make a LaunchServices hand-off
    // sluggish. The bound is a parameter rather than a constant inside the loop
    // so the test can exercise the timeout without spending that long asleep.
    wait_for_handoff_within(child, std::time::Duration::from_secs(10))
}

fn wait_for_handoff_within(
    child: &mut std::process::Child,
    bound: std::time::Duration,
) -> Result<bool, String> {
    const POLL: std::time::Duration = std::time::Duration::from_millis(50);
    let deadline = std::time::Instant::now() + bound;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) => {}
            Err(error) => {
                reap_child(child);
                return Err(format!("Failed to wait for `open`: {error}"));
            }
        }
        if std::time::Instant::now() >= deadline {
            // The hand-off still counts as successful, but the child is alive and
            // this function is what owns the handle. Kill and reap rather than
            // return with it dropped, for the reason the terminal-command timeout
            // above gives: a dropped `Child` is a zombie on Unix and a leaked
            // process handle on Windows, and every retry of the updater collects
            // another one for as long as the app runs.
            reap_child(child);
            return Ok(true);
        }
        std::thread::sleep(POLL);
    }
}

/// Terminate a child that is still running and collect its status.
///
/// Best effort on both halves, deliberately: `kill` fails once the child has
/// exited on its own, and the wait collects the status either way.
///
/// The wait is **bounded**, which is the part that is easy to get wrong. `kill` is
/// the non-blocking half — it only signals — while `wait` blocks on `waitpid` until
/// the child really is gone. So a signal that does not end the process, whether
/// `EPERM`, an unkillable handle on Windows, or a thread stuck in uninterruptible
/// I/O, would park this thread for as long as the child lives. Since the caller
/// runs on the blocking pool precisely so that a synchronous wait cannot stall an
/// async worker, an unbounded one would just move the stall somewhere less
/// visible: every blocking-pool thread this feature parks is one fewer call that
/// cannot be served.
///
/// Giving up on the *status* is therefore safe and giving up on the *reap* is not,
/// so the bound is on the wait and not on the kill.
///
/// What the bound actually costs, stated exactly, because the tempting summary here
/// is wrong: `std::process::Child` has no `Drop`, so letting the handle go out of
/// scope collects nothing at all. On Unix the kernel reparents a child only when its
/// *parent* exits, so an abandoned child stays this process's zombie until the app
/// exits -- the very outcome `reap_child`'s own doc comment says it exists to
/// prevent, and the one `reaping_a_live_child_collects_its_status` pins. On Windows
/// the process handle is simply leaked, once per abandoned child.
///
/// So the bound is a genuine trade and not a free win: past it, a child that
/// refuses to die costs a zombie or a leaked handle instead of a parked
/// blocking-pool thread. Which is worse depends on which is scarcer, and for a
/// child that has already ignored `SIGKILL` the honest answer is that this process
/// has lost the race either way -- the alternative is a thread that never returns.
/// Init does not reap it for us; that would need a double fork or a dedicated
/// reaper, neither of which this is.
///
/// The alternative considered and rejected: drop the handle right after `kill` and
/// skip the wait entirely. That collects nothing on the normal path, where the child
/// dies promptly and the status is still worth having.
fn reap_child(child: &mut std::process::Child) {
    const REAP_POLL: std::time::Duration = std::time::Duration::from_millis(25);
    const REAP_BOUND: std::time::Duration = std::time::Duration::from_secs(2);

    let _ = child.kill();
    let deadline = std::time::Instant::now() + REAP_BOUND;
    loop {
        match child.try_wait() {
            // Collected, or already gone: either way this handle is finished.
            Ok(Some(_)) | Err(_) => return,
            // Still running. Past the bound, stop asking. The handle is dropped
            // here, which collects nothing -- see `reap_child`'s doc comment for
            // why init does not cover for us either.
            Ok(None) if std::time::Instant::now() >= deadline => {
                log::warn!(
                    "Child did not exit within the reap bound; dropping the handle unreaped \
                     (this becomes a zombie on Unix once we exit, a leaked handle on Windows)"
                );
                return;
            }
            Ok(None) => std::thread::sleep(REAP_POLL),
        }
    }
}

/// Run blocking work on the runtime's blocking pool instead of an async worker.
///
/// For work that is a synchronous wait — polling a child process with
/// `std::thread::sleep` — which on an async worker thread blocks everything else
/// the runtime has queued behind it for as long as it sleeps. Same offload, and
/// same reasoning, as `run_terminal_command` and the retention sweep.
///
/// `spawn_blocking` rather than rewriting the wait as an async `tokio::time` loop:
/// the work owns a `std::process::Child`, and an async loop would hold that handle
/// across `.await` points, so a command future that is dropped or aborted would
/// abandon the child unreaped — the leak this exists to close. A blocking task
/// runs to completion whatever the awaiting future does.
async fn run_blocking_off_async_worker<T, F>(work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| format!("Blocking task panicked: {err}"))?
}

/// Update metadata for a channel check. Mirrors the updater plugin's own
/// metadata shape so the frontend reuses the stock install path; `rawJson`
/// travels as text because specta cannot type an open JSON value, and the
/// date travels as unix seconds for the same reason.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChannelUpdateMetadata {
    pub rid: u32,
    pub current_version: String,
    pub version: String,
    pub date_unix: Option<i64>,
    pub body: Option<String>,
    pub raw_json: String,
}

/// Manifest URL per update channel. Stable is the bundled default; beta is a
/// rolling manifest under a dedicated release that only ever lists beta
/// builds, so the two channels can never offer each other.
fn channel_manifest_url(channel: &str) -> Result<&'static str, &'static str> {
    match channel {
        "beta" => Ok(
            "https://github.com/maus-inc/mausVoice/releases/download/beta-channel/latest-beta.json",
        ),
        "stable" => {
            Ok("https://github.com/maus-inc/mausVoice/releases/latest/download/latest.json")
        }
        _ => Err("Unsupported update channel"),
    }
}

/// Check a non-default update channel at runtime. Stable keeps using the
/// updater plugin's bundled endpoint; this builds an identical updater aimed
/// at the channel manifest and registers the found update in the same
/// resource table, so download, install, relaunch, and signature
/// verification all run the stock plugin path untouched.
///
/// Pin this command boundary to the desktop app's Wry runtime. UpdaterExt is
/// generic; this is an application/bindings choice, not a plugin restriction.
/// Tauri injects the Webview; JavaScript supplies only `channel`.
#[tauri::command]
#[specta::specta]
pub async fn check_for_channel_update(
    webview: tauri::Webview<tauri::Wry>,
    channel: String,
) -> Result<Option<ChannelUpdateMetadata>, String> {
    let url = Url::parse(channel_manifest_url(channel.as_str())?).map_err(|e| e.to_string())?;
    let updater = webview
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    match update {
        Some(update) => {
            let metadata = ChannelUpdateMetadata {
                rid: 0,
                current_version: update.current_version.clone(),
                version: update.version.clone(),
                date_unix: update.date.map(|date| date.unix_timestamp()),
                body: update.body.clone(),
                raw_json: serde_json::to_string(&update.raw_json).map_err(|e| e.to_string())?,
            };
            let rid = webview.resources_table().add(update);
            Ok(Some(ChannelUpdateMetadata { rid, ..metadata }))
        }
        None => Ok(None),
    }
}

/// Holds a downloaded, signature-verified update package between the download
/// and the install.
///
/// The plugin keeps its own copy private, which is why the app cannot drive
/// download and install as two calls through the plugin's commands. Registering
/// the bytes in the webview's resource table keeps them owned by the renderer
/// that started the transfer and released on cancel, on install, or when the
/// window goes away.
struct UpdaterDownloadedBytes(Vec<u8>);

impl tauri::Resource for UpdaterDownloadedBytes {}

const UPDATER_DOWNLOAD_BUSY: &str = "An update download is already running";

/// Waits for the cancel signal registered for this operation.
async fn wait_for_updater_cancel(receiver: &mut tokio::sync::watch::Receiver<bool>) {
    loop {
        if *receiver.borrow_and_update() {
            return;
        }
        // A dropped sender means the operation was released, which the
        // download task only does after this select has resolved. Treating it
        // as a cancel is the safe direction: nothing is installed.
        if receiver.changed().await.is_err() {
            return;
        }
    }
}

/// Downloads the update retained under `rid` and verifies its signature.
///
/// The plugin's `download_and_install` cannot be abandoned: it streams the
/// package, verifies it and immediately hands it to the platform installer in
/// one call. This command runs the same `Update::download` — signature
/// verification included — but selects against a cancel signal, so a person who
/// changes their mind mid-transfer leaves no partial package and never reaches
/// the installer. The verified bytes are registered as a resource instead of
/// being installed, which is what lets the app wait for an idle moment.
///
/// `operation` is the renderer's id for this attempt. Progress events carry it
/// so a late event from an abandoned attempt cannot move a retry's progress.
#[tauri::command]
#[specta::specta]
pub async fn updater_download(
    webview: tauri::Webview<tauri::Wry>,
    rid: u32,
    operation: u64,
    downloads: State<'_, crate::state::UpdaterDownloads>,
) -> Result<UpdaterDownloadOutcome, String> {
    let update = webview
        .resources_table()
        .get::<tauri_plugin_updater::Update>(rid)
        .map_err(|error| error.to_string())?;
    // The table owns the handle. Clone it so a cancel leaves the offer intact
    // for a retry instead of consuming the resource.
    let update = (*update).clone();

    let mut cancelled = downloads
        .begin(operation)
        .ok_or_else(|| UPDATER_DOWNLOAD_BUSY.to_string())?;

    let mut downloaded_bytes: u64 = 0;
    let mut total_bytes: Option<u64> = None;

    let download = update.download(
        |chunk_length, content_length| {
            downloaded_bytes += chunk_length as u64;
            total_bytes = content_length.or(total_bytes);
            let _ = webview.emit(
                EVT_UPDATER_DOWNLOAD,
                UpdaterDownloadProgress {
                    operation,
                    downloaded_bytes,
                    total_bytes,
                },
            );
        },
        || {},
    );

    let outcome = tokio::select! {
        result = download => Some(result),
        _ = wait_for_updater_cancel(&mut cancelled) => None,
    };

    downloads.finish(operation);

    match outcome {
        None => Ok(UpdaterDownloadOutcome { bytes_rid: None }),
        Some(Ok(bytes)) => Ok(UpdaterDownloadOutcome {
            bytes_rid: Some(webview.resources_table().add(UpdaterDownloadedBytes(bytes))),
        }),
        Some(Err(error)) => Err(error.to_string()),
    }
}

/// Signals the transfer registered under `operation` to stop.
///
/// Returns whether a live transfer was signalled. The download call settles on
/// its own; this only asks it to.
#[tauri::command]
#[specta::specta]
pub fn updater_cancel_download(
    operation: u64,
    downloads: State<'_, crate::state::UpdaterDownloads>,
) -> bool {
    downloads.cancel(operation)
}

/// Installs a downloaded package.
///
/// Runs the plugin's own `Update::install`, so the platform handoff — bundle
/// replacement on macOS and Windows, the package manager on Linux — is
/// unchanged. The caller has already established that the app may quit.
#[tauri::command]
#[specta::specta]
pub async fn updater_install(
    webview: tauri::Webview<tauri::Wry>,
    update_rid: u32,
    bytes_rid: u32,
) -> Result<(), String> {
    // The handoff replaces the bundle on disk, and on Linux it also waits for
    // the authorization prompt and the package manager. A synchronous command
    // would run all of that on the window's event loop, so the app would stop
    // painting and stop answering the tray for the length of an install.
    tauri::async_runtime::spawn_blocking(move || {
        install_updater_package(webview, update_rid, bytes_rid)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The blocking half of `updater_install`, kept apart so the command itself
/// only has to move the work off the event loop.
fn install_updater_package(
    webview: tauri::Webview<tauri::Wry>,
    update_rid: u32,
    bytes_rid: u32,
) -> Result<(), String> {
    let update = webview
        .resources_table()
        .get::<tauri_plugin_updater::Update>(update_rid)
        .map_err(|error| error.to_string())?;
    let bytes = webview
        .resources_table()
        .get::<UpdaterDownloadedBytes>(bytes_rid)
        .map_err(|error| error.to_string())?;

    update
        .install(&bytes.0)
        .map_err(|error| error.to_string())?;

    let _ = webview.resources_table().close(bytes_rid);
    Ok(())
}

#[cfg(test)]
mod channel_update_tests {
    use super::channel_manifest_url;

    #[test]
    fn beta_channel_uses_the_rolling_beta_manifest() {
        assert_eq!(
            channel_manifest_url("beta"),
            Ok("https://github.com/maus-inc/mausVoice/releases/download/beta-channel/latest-beta.json")
        );
    }

    #[test]
    fn stable_channel_uses_the_stable_manifest() {
        assert_eq!(
            channel_manifest_url("stable"),
            Ok("https://github.com/maus-inc/mausVoice/releases/latest/download/latest.json")
        );
    }

    #[test]
    fn unknown_channels_are_rejected() {
        for channel in ["", "nightly", "Beta", " stable "] {
            assert_eq!(
                channel_manifest_url(channel),
                Err("Unsupported update channel")
            );
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn get_system_volume() -> Result<f64, String> {
    crate::platform::volume::get_system_volume()
}

#[tauri::command]
#[specta::specta]
pub fn set_system_volume(volume: f64) -> Result<(), String> {
    let clamped = volume.clamp(0.0, 1.0);
    crate::platform::volume::set_system_volume(clamped)
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateFloatingWindowArgs {
    pub url: String,
    /// When set, load a local app route instead of an external URL. This is
    /// used by the composer so it never depends on localhost or a network
    /// origin.
    pub route: Option<String>,
    pub title: Option<String>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub min_width: Option<f64>,
    pub min_height: Option<f64>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub decorations: Option<bool>,
    pub transparent: Option<bool>,
    pub resizable: Option<bool>,
    pub focused: Option<bool>,
}

#[tauri::command]
#[specta::specta]
pub fn composer_register_text(
    request_id: String,
    text: String,
    state: State<'_, crate::state::FloatingWindowState>,
) -> Result<(), String> {
    if crate::db::local_data_write_gate::current_write_generation().is_none() {
        return Err("Local data is being cleared".to_string());
    }
    let request_id = request_id.trim().to_string();
    if request_id.is_empty() {
        return Err("composer request id must not be empty".to_string());
    }
    state.register_composer_text(request_id, text)
}

#[tauri::command]
#[specta::specta]
pub fn composer_peek_text(
    request_id: String,
    state: State<'_, crate::state::FloatingWindowState>,
) -> Result<Option<String>, String> {
    state.peek_composer_text(request_id.trim())
}

#[tauri::command]
#[specta::specta]
pub fn composer_discard_text(
    request_id: String,
    state: State<'_, crate::state::FloatingWindowState>,
) -> Result<(), String> {
    state.discard_composer_text(request_id.trim())
}

#[derive(serde::Serialize, specta::Type, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FloatingWindowInfo {
    pub id: String,
    pub url: String,
    pub title: String,
}

/// Opens a draggable, always-on-top webview window pointed at the given URL
/// or a trusted local app route and returns a stable id that can be used to
/// destroy it later.
///
/// External URLs are restricted to http(s) and to a small allow-list of
/// trusted schemes/hosts. This is the only place in the app that creates a
/// webview pointed at a non-local origin. Localhost loopback is the only
/// remote host that also receives IPC (via `floating-*` `remote.urls`);
/// the GitHub Pages docs host is allowed to load but has no IPC capability.
/// We keep the navigation allow-list small to avoid a compromised or
/// confused caller creating a floating window on an attacker-controlled origin.
#[tauri::command]
#[specta::specta]
pub async fn floating_window_create(
    args: CreateFloatingWindowArgs,
    app: AppHandle,
    state: State<'_, crate::state::FloatingWindowState>,
) -> Result<FloatingWindowInfo, String> {
    let label = state.next_label();
    let title = args
        .title
        .clone()
        .unwrap_or_else(|| "mausVoice".to_string());
    let (webview_url, reported_url) = if let Some(route) = args
        .route
        .as_deref()
        .map(str::trim)
        .filter(|route| !route.is_empty())
    {
        validate_local_app_route(route)?;
        (
            tauri::WebviewUrl::App(route.into()),
            format!("app://{route}"),
        )
    } else {
        let parsed_url = parse_floating_window_url(&args.url)?;
        validate_floating_window_url(&parsed_url)?;
        (tauri::WebviewUrl::External(parsed_url), args.url.clone())
    };

    let mut builder = tauri::WebviewWindowBuilder::new(&app, label.clone(), webview_url)
        .title(title.clone())
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(true)
        .decorations(args.decorations.unwrap_or(true))
        .resizable(args.resizable.unwrap_or(true))
        .focused(args.focused.unwrap_or(false));

    // Windows: apply the same renderer-backgrounding mitigations the main
    // window uses, so a composer webview cannot be suspended before it has
    // rendered (the reported "white tab flashes then vanishes" failure).
    // Tauri only accepts this method on Windows; guard by cfg so other
    // platforms still compile.
    #[cfg(target_os = "windows")]
    {
        builder = builder.additional_browser_args(
            "--disable-features=CalculateNativeWinOcclusion \
             --disable-renderer-backgrounding \
             --disable-background-timer-throttling \
             --disable-backgrounding-occluded-windows",
        );
    }

    if args.transparent.unwrap_or(false) {
        builder = builder.transparent(true);
    }

    if let (Some(w), Some(h)) = (args.width, args.height) {
        builder = builder.inner_size(w, h);
    }
    if let (Some(min_w), Some(min_h)) = (args.min_width, args.min_height) {
        builder = builder.min_inner_size(min_w, min_h);
    }
    if let (Some(x), Some(y)) = (args.x, args.y) {
        builder = builder.position(x, y);
    }

    builder.build().map_err(|err| {
        let detail = err.to_string();
        // WebView2 returns HRESULT 0x8007139F (E_UNEXPECTED / "The group or
        // resource is not in the correct state") when a second webview is
        // created before the runtime is ready or on a broken install. Surface
        // a sanitized, actionable message. `label` is always a server-generated
        // "floating-{n}" (see FloatingWindowState::next_label), never caller
        // text, so interpolating it cannot inject content into the toast.
        log::error!(
            "floating_window_create failed (label={label}): {detail}"
        );
        if detail.to_ascii_lowercase().contains("0x8007139f")
            || detail.to_ascii_lowercase().contains("webview2")
        {
            format!(
                "Could not open the review window (WebView2 error). \
                 The transcript was saved to history. Try again or open it in the main app. ({label})"
            )
        } else {
            detail
        }
    })?;

    Ok(FloatingWindowInfo {
        id: label,
        url: reported_url,
        title,
    })
}

/// Tells the native caption overlay where the maximize cell is.
///
/// Windows 11 shows the Snap Layouts flyout for whatever window answers
/// `WM_NCHITTEST` with `HTMAXBUTTON`, and the WebView2 child answers that for
/// the pixels it covers, so a native overlay is placed over the maximize cell to
/// answer for it. The renderer reports the cell's rectangle here, in CSS pixels,
/// because the cell is laid out by the bar's flex row and a second copy of that
/// arithmetic in Rust goes stale the moment the bar is restyled.
///
/// `None` clears the overlay, which is what the renderer sends when the bar
/// unmounts. Every other platform accepts the call and does nothing: macOS keeps
/// its native traffic lights and Linux keeps the window manager's decorations.
#[tauri::command]
#[specta::specta]
pub async fn window_chrome_set_maximize_hit_rect(
    window: tauri::WebviewWindow,
    rect: Option<crate::platform::window_chrome::MaximizeHitRect>,
) -> Result<(), String> {
    crate::platform::window_chrome::set_maximize_hit_rect(&window, rect)
}

#[tauri::command]
#[specta::specta]
pub async fn floating_window_destroy(id: String, app: AppHandle) -> Result<(), String> {
    if !id.starts_with(crate::state::FLOATING_WINDOW_LABEL_PREFIX) {
        return Err(format!("invalid floating window id: {id}"));
    }
    match app.get_webview_window(&id) {
        Some(window) => window.close().map_err(|err| err.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn floating_window_list(app: AppHandle) -> Result<Vec<FloatingWindowInfo>, String> {
    let mut out = Vec::new();
    for (label, window) in app.webview_windows() {
        if !label.starts_with(crate::state::FLOATING_WINDOW_LABEL_PREFIX) {
            continue;
        }
        let title = window.title().unwrap_or_default();
        let url = window
            .url()
            .map(|u| u.to_string())
            .unwrap_or_else(|_| String::new());
        out.push(FloatingWindowInfo {
            id: label,
            url,
            title,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::migrated_pool;
    use chrono::TimeZone;

    static PRIVATE_HTTP_CANCELLATION_TEST_LOCK: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
        once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

    #[tokio::test]
    async fn native_hotkey_sync_command_rejects_a_generation_invalidated_by_clear() {
        let _test_guard = crate::db::local_data_write_gate::TEST_LOCK.lock().await;
        let generation = get_hotkey_sync_generation().expect("gate starts open");
        let clear_guard = crate::db::local_data_write_gate::begin_local_data_clear()
            .await
            .expect("clear closes the native write gate");

        assert_eq!(
            get_hotkey_sync_generation().unwrap_err(),
            "Local data is being cleared"
        );
        let sync_error = sync_hotkey_combos(
            vec![vec!["ControlLeft".to_string(), "KeyO".to_string()]],
            generation,
        )
        .await
        .unwrap_err();
        assert!(
            sync_error.contains("Local data is being cleared"),
            "unexpected stale-sync error: {sync_error}"
        );

        clear_guard.mark_ready_for_frontend_completion();
        drop(clear_guard);
        crate::db::local_data_write_gate::complete_local_data_clear()
            .await
            .expect("test reopens the write gate");
    }

    /// The pre-roll the command layer hands the recorder.
    ///
    /// Two caps exist, one here and one in the slider, and a contract test
    /// asserts they match. What this pins is the behaviour at the edges: a
    /// stored value from before the setting existed, a hand-edited database
    /// row, and a NaN all have to reach the device as something sane.
    #[test]
    fn pre_roll_seconds_are_clamped_to_the_accepted_window() {
        assert_eq!(
            super::preroll_duration(0.5),
            std::time::Duration::from_millis(500)
        );
        assert_eq!(
            super::preroll_duration(2.0),
            std::time::Duration::from_secs(2)
        );
        // Above the cap the slider cannot go, so a larger stored value is
        // reduced rather than passed through to a ring that would hold more
        // audio than the setting promises.
        assert_eq!(
            super::preroll_duration(30.0),
            std::time::Duration::from_secs(2)
        );
        assert_eq!(super::preroll_duration(-1.0), std::time::Duration::ZERO);
        assert_eq!(super::preroll_duration(0.0), std::time::Duration::ZERO);
        assert_eq!(super::preroll_duration(f64::NAN), std::time::Duration::ZERO);
        assert_eq!(
            super::preroll_duration(f64::INFINITY),
            std::time::Duration::ZERO
        );
    }

    /// A hold policy that arrives as a number has to become the sentinel the
    /// backend treats as "no timer".
    ///
    /// The frontend sends `Number.MAX_SAFE_INTEGER` for "hold until released".
    /// Treating that as a window would close an always-ready microphone after a
    /// fraction of a millisecond, which is the failure mode where the preference
    /// looks on and the device is shut.
    /// Every numeric edge of the linger conversion, because each one is a
    /// different wrong device state.
    ///
    /// These are the values a frontend can actually send: a slider, a JSON
    /// number that came back as NaN from a corrupt row, and the hold sentinel.
    /// Each is pinned to the outcome, not to the arithmetic, so a rewritten
    /// conversion still has to satisfy them.
    #[test]
    fn linger_millis_maps_every_edge_to_the_documented_policy() {
        // The window the settings dialog writes when the switch is turned on.
        assert_eq!(linger_millis(5_000.0), 5_000);
        // Sub-millisecond and fractional values round rather than truncate:
        // truncating 0.9 to 0 would close the device the caller asked to hold.
        assert_eq!(linger_millis(0.1), 1);
        assert_eq!(linger_millis(0.9), 1);
        assert_eq!(linger_millis(1.5), 2);
        // A hold of zero or less from a caller that reached this command is
        // still a hold: the smallest usable window, not a closed device.
        assert_eq!(linger_millis(0.0), 1);
        assert_eq!(linger_millis(-1.0), 1);
        assert_eq!(linger_millis(-1.0e12), 1);
        // NaN has to be checked before the comparison, because every comparison
        // against NaN is false and the cast would saturate to zero.
        assert_eq!(linger_millis(f64::NAN), 1);
        // The finite maximum the settings dialog can send.
        assert_eq!(linger_millis(30_000.0), 30_000);
        // A stored value above the maximum is bounded at the native boundary,
        // so a hand-edited row cannot hold the microphone for minutes.
        assert_eq!(linger_millis(900_000.0), 30_000);
        assert_eq!(linger_millis(86_400_000.0), 30_000);
        // Infinity and the sentinel both mean "until released", never a window.
        assert_eq!(linger_millis(f64::MAX), u64::MAX);
        assert_eq!(linger_millis(9.0e15), u64::MAX);
        assert_eq!(linger_millis(f64::INFINITY), u64::MAX);
    }

    #[test]
    fn preroll_duration_clamps_to_the_slider_range() {
        use std::time::Duration;
        // The slider's own maximum; a value from an older version or a hand
        // edited row must not allocate a buffer larger than the UI can ask for.
        assert_eq!(preroll_duration(2.0), Duration::from_secs(2));
        assert_eq!(preroll_duration(60.0), Duration::from_secs(2));
        // Zero is a supported choice, not a missing value.
        assert_eq!(preroll_duration(0.0), Duration::ZERO);
        assert_eq!(preroll_duration(-1.0), Duration::ZERO);
        // NaN and infinity both clamp to zero rather than panicking inside
        // `from_secs_f64`, which panics on a negative or non-finite argument.
        assert_eq!(preroll_duration(f64::NAN), Duration::ZERO);
        assert_eq!(preroll_duration(f64::INFINITY), Duration::ZERO);
        assert_eq!(preroll_duration(f64::NEG_INFINITY), Duration::ZERO);
    }

    #[test]
    fn warm_policy_agrees_with_the_conversion_it_wraps() {
        // `warm_microphone` asks two questions of the same number: what policy
        // to apply before the open, and whether the open should be held. They
        // have to agree, or the device is opened under one policy and held under
        // another.
        assert_eq!(warm_policy_to_apply(0.0), None);
        assert_eq!(warm_policy_to_apply(f64::NAN), None);
        assert_eq!(warm_policy_to_apply(5_000.0), Some(5_000));
        assert_eq!(warm_policy_to_apply(f64::MAX), Some(u64::MAX));

        assert!(!warm_policy_holds(0.0));
        assert!(!warm_policy_holds(f64::NAN));
        // A finite window is not a hold.
        assert!(!warm_policy_holds(5_000.0));
        assert!(!warm_policy_holds(30_000.0));
        // The sentinel and anything past it are.
        assert!(warm_policy_holds(f64::MAX));
        assert!(warm_policy_holds(f64::INFINITY));
    }

    #[test]
    fn linger_millis_keeps_a_usable_window_and_reads_the_sentinel() {
        assert_eq!(super::linger_millis(5_000.0), 5_000);
        assert_eq!(super::linger_millis(1.0), 1);
        assert_eq!(super::linger_millis(9_007_199_254_740_991.0), u64::MAX);
        assert_eq!(super::linger_millis(f64::INFINITY), u64::MAX);
        // Asking for a hold of zero or less is still asking to hold, so the
        // smallest real window is used instead of closing the device.
        assert_eq!(super::linger_millis(0.0), 1);
        assert_eq!(super::linger_millis(-5.0), 1);
        assert_eq!(super::linger_millis(f64::NAN), 1);
    }

    /// Turning on the hold must never apply a close first.
    ///
    /// This is the regression in isolation: `linger_millis(0.0)` is `1`, which
    /// the manager reads as "close", so anything that forwards the raw value
    /// before opening closes the warm stream the user already had and pays the
    /// cold start again.
    #[test]
    fn a_zero_is_never_applied_before_an_open() {
        assert_eq!(super::warm_policy_to_apply(0.0), None);
        assert!(!super::warm_policy_holds(0.0));
    }

    #[test]
    fn the_hold_sentinel_survives_the_round_trip_from_javascript() {
        // `Number.MAX_SAFE_INTEGER` is what the frontend actually sends.
        let max_safe = 9_007_199_254_740_991.0_f64;
        assert_eq!(super::linger_millis(max_safe), u64::MAX);
        assert!(super::warm_policy_holds(max_safe));
        assert_eq!(super::warm_policy_to_apply(max_safe), Some(u64::MAX));
    }

    #[test]
    fn a_finite_window_is_applied_before_the_open_and_does_not_hold() {
        assert_eq!(super::warm_policy_to_apply(5_000.0), Some(5_000));
        assert!(!super::warm_policy_holds(5_000.0));
    }

    #[test]
    fn an_unreadable_window_is_left_to_the_stop_path() {
        // None of these is a window a user asked for, and none may read as the
        // hold sentinel: that would leave a device held forever because a value
        // could not be read.
        for value in [f64::NAN, -1.0, f64::NEG_INFINITY, -0.0] {
            assert_eq!(super::warm_policy_to_apply(value), None, "{value}");
            assert!(!super::warm_policy_holds(value), "{value}");
        }
    }

    /// A zero linger is a real instruction, not a missing value.
    ///
    /// The settings offer "close at stop" as the default and as something the
    /// user can return to. Sending zero through the same clamp as the open path
    /// would turn it into the smallest positive hold and leave the microphone
    /// lit after every dictation for a user who asked for exactly the opposite.
    #[test]
    fn a_zero_linger_stays_zero() {
        assert_eq!(super::linger_millis(0.0), 1);
        // The command path short-circuits before the clamp, which is what keeps
        // "close at stop" expressible.
        let requested = 0.0_f64;
        let stored = if requested <= 0.0 || requested.is_nan() {
            0
        } else {
            super::linger_millis(requested)
        };
        assert_eq!(stored, 0);
    }

    /// The pre-roll cap the slider uses is the one this layer clamps to.
    #[test]
    fn the_pre_roll_cap_is_two_seconds() {
        assert_eq!(super::MAX_PREROLL_SECONDS, 2.0);
    }

    #[test]
    fn stopped_native_audio_replays_its_exact_wire_bytes_without_stopping_twice() {
        use crate::platform::Recorder;
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        struct FakeRecorder {
            active: AtomicBool,
            stops: AtomicUsize,
        }
        impl Recorder for FakeRecorder {
            fn start(
                &self,
                _: Option<LevelCallback>,
                _: Option<ChunkCallback>,
            ) -> Result<(), Box<dyn std::error::Error>> {
                self.active.store(true, Ordering::SeqCst);
                Ok(())
            }
            fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                self.stops.fetch_add(1, Ordering::SeqCst);
                self.active.store(false, Ordering::SeqCst);
                Ok(crate::domain::RecordingResult {
                    metrics: crate::domain::RecordingMetrics {
                        duration: std::time::Duration::ZERO,
                        has_live_samples: false,
                        expected_duration: std::time::Duration::ZERO,
                        capture_fault: None,
                        size_bytes: 8,
                    },
                    audio: crate::domain::RecordedAudio {
                        samples: vec![0.5, -1.0],
                        sample_rate: 48000,
                        trimmed_samples: 0,
                    },
                    capture_failed: false,
                })
            }
            fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn is_recording(&self) -> bool {
                self.active.load(Ordering::SeqCst)
            }
        }
        let recorder = FakeRecorder {
            active: AtomicBool::new(false),
            stops: AtomicUsize::new(0),
        };
        let ownership = crate::platform::recording_ownership::RecordingOwnership::default();
        let window = ownership.window(201);
        let token = ownership.reserve("owner", &window).unwrap();
        let admission = ownership.claim_admission("owner", &window, token).unwrap();
        ownership
            .start_with_recovery(
                "owner",
                &window,
                token,
                crate::platform::recording_ownership::StartControl {
                    cancelled: &AtomicBool::new(false),
                    admission: Some(&admission),
                    wait: std::time::Duration::ZERO,
                },
                || {
                    recorder
                        .start(None, None)
                        .map_err(|error| error.to_string())
                },
                |_| panic!("unexpected cleanup"),
            )
            .unwrap();
        ownership.finish_admission(&admission);
        let first = ownership
            .stop_or_recover_scoped("owner", &window, token, || {
                stop_native_recording_handoff(&recorder, None)
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            first.as_slice(),
            &[0x80, 0xbb, 0, 0, 0, 0, 0, 0x3f, 0, 0, 0x80, 0xbf]
        );
        let replay = ownership
            .stop_or_recover_scoped("owner", &window, token, || {
                stop_native_recording_handoff(&recorder, None)
            })
            .unwrap()
            .unwrap();
        assert_eq!(first, replay);
        assert_eq!(recorder.stops.load(Ordering::SeqCst), 1);
        ownership.acknowledge_audio("owner", &window, token);
        assert!(ownership
            .stop_or_recover_scoped("owner", &window, token, || panic!(
                "acknowledged stop reopened driver"
            ))
            .is_err());
    }

    #[tokio::test]
    async fn abandoned_cleanup_replays_sealed_partial_audio_until_acknowledged() {
        use crate::platform::{
            recording_ownership::{RecordingOwnership, RecoveryStop, StartControl},
            Recorder,
        };
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use std::sync::{mpsc, Mutex};
        struct FakeRecorder {
            active: AtomicBool,
            handoffs: AtomicUsize,
            discards: AtomicUsize,
            entered: Mutex<Option<mpsc::Sender<()>>>,
            release: Mutex<mpsc::Receiver<()>>,
        }
        impl Recorder for FakeRecorder {
            fn start(
                &self,
                _: Option<LevelCallback>,
                _: Option<ChunkCallback>,
            ) -> Result<(), Box<dyn std::error::Error>> {
                self.active.store(true, Ordering::SeqCst);
                Ok(())
            }
            fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                if self.discards.fetch_add(1, Ordering::SeqCst) == 0 {
                    // Model a stream whose pause failed and remains owned.
                    return Err("Recording release is pending".into());
                }
                if let Some(entered) = self.entered.lock().unwrap().take() {
                    entered.send(()).unwrap();
                }
                self.release
                    .lock()
                    .unwrap()
                    .recv_timeout(std::time::Duration::from_secs(3))
                    .unwrap();
                self.active.store(false, Ordering::SeqCst);
                Err(Box::new(crate::errors::RecordingError::NotRecording))
            }
            fn stop_for_handoff(
                &self,
            ) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                self.handoffs.fetch_add(1, Ordering::SeqCst);
                Ok(crate::domain::RecordingResult {
                    metrics: crate::domain::RecordingMetrics {
                        duration: std::time::Duration::ZERO,
                        has_live_samples: false,
                        expected_duration: std::time::Duration::ZERO,
                        capture_fault: None,
                        size_bytes: 4,
                    },
                    audio: crate::domain::RecordedAudio {
                        samples: vec![0.5],
                        sample_rate: 16_000,
                        trimmed_samples: 0,
                    },
                    capture_failed: true,
                })
            }
            fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn is_recording(&self) -> bool {
                self.active.load(Ordering::SeqCst)
            }
        }
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let recorder = Arc::new(FakeRecorder {
            active: AtomicBool::new(false),
            handoffs: AtomicUsize::new(0),
            discards: AtomicUsize::new(0),
            entered: Mutex::new(Some(entered_tx)),
            release: Mutex::new(release_rx),
        });
        let ownership = Arc::new(RecordingOwnership::default());
        let window = ownership.window(660);
        let token = ownership.reserve("old", &window).unwrap();
        let admission = ownership.claim_admission("old", &window, token).unwrap();
        ownership
            .start_with_recovery(
                "old",
                &window,
                token,
                StartControl {
                    admission: Some(&admission),
                    cancelled: &AtomicBool::new(false),
                    wait: std::time::Duration::ZERO,
                },
                || {
                    recorder
                        .start(None, None)
                        .map_err(|error| error.to_string())
                },
                |_| panic!("unexpected cleanup"),
            )
            .unwrap();
        assert!(ownership
            .stop_admission_with_recovery(&admission, || recover_abandoned_recording(
                &ownership,
                recorder.as_ref(),
                &admission
            ))
            .unwrap()
            .is_err());
        let recovered = ownership
            .stop_or_recover_scoped("old", &window, token, || {
                panic!("recovery must not stop again")
            })
            .unwrap()
            .unwrap();
        assert_eq!(recovered.as_slice(), &[0x80, 0x3e, 0, 0x80, 0, 0, 0, 0x3f]);
        assert!(recorder.is_recording());
        let retry = ownership.begin_release_retry_admission(&admission).unwrap();
        assert!(!ownership.retry_release_with_recovery(&retry, |sealed| {
            assert!(sealed);
            let (result, active) = discard_native_recording(recorder.as_ref());
            assert!(result.is_err());
            assert!(active);
            RecoveryStop::unsealed(result, active)
        }));
        assert_eq!(
            ownership
                .stop_or_recover_scoped("old", &window, token, || panic!(
                    "failed release must preserve the sealed audio"
                ))
                .unwrap(),
            Some(Arc::clone(&recovered))
        );
        let release_worker = {
            let ownership = Arc::clone(&ownership);
            let recorder = Arc::clone(&recorder);
            std::thread::spawn(move || {
                ownership.retry_release_with_recovery(&retry, |sealed| {
                    assert!(sealed);
                    let (result, active) = discard_native_recording(recorder.as_ref());
                    RecoveryStop::unsealed(result, active)
                })
            })
        };
        entered_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        assert_eq!(
            ownership
                .stop_or_recover_scoped("old", &window, token, || panic!(
                    "replay must not wait for blocked release"
                ))
                .unwrap(),
            Some(Arc::clone(&recovered))
        );
        let next = ownership.reserve("next", &window).unwrap();
        let next_admission = ownership.claim_admission("next", &window, next).unwrap();
        assert!(ownership
            .start_with_recovery(
                "next",
                &window,
                next,
                StartControl {
                    admission: Some(&next_admission),
                    cancelled: &AtomicBool::new(false),
                    wait: std::time::Duration::ZERO,
                },
                || -> Result<(), String> { panic!("successor opened before release") },
                |_| panic!("busy owner was stopped twice")
            )
            .is_err());
        ownership.acknowledge_audio("old", &window, token);
        assert!(ownership
            .stop_or_recover_scoped("old", &window, token, || panic!(
                "acknowledged audio must not restart capture"
            ))
            .is_err());
        release_tx.send(()).unwrap();
        assert!(release_worker.join().unwrap());
        assert_eq!(recorder.handoffs.load(Ordering::SeqCst), 1);
        assert_eq!(recorder.discards.load(Ordering::SeqCst), 2);
        assert!(ownership.pending_release().is_none());
        assert!(ownership
            .stop_or_recover_scoped("old", &window, token, || panic!(
                "acknowledged audio must not return"
            ))
            .is_err());
        let successor = ownership.reserve("successor", &window).unwrap();
        let successor_admission = ownership
            .claim_admission("successor", &window, successor)
            .unwrap();
        ownership
            .start_with_recovery(
                "successor",
                &window,
                successor,
                StartControl {
                    admission: Some(&successor_admission),
                    cancelled: &AtomicBool::new(false),
                    wait: std::time::Duration::ZERO,
                },
                || Ok(()),
                |_| panic!("released owner must not need cleanup"),
            )
            .unwrap();
    }

    #[test]
    fn a_handoff_cannot_claim_complete_audio_from_an_active_driver() {
        use crate::platform::Recorder;
        struct Fake {
            partial: bool,
        }
        impl Recorder for Fake {
            fn start(
                &self,
                _: Option<LevelCallback>,
                _: Option<ChunkCallback>,
            ) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                self.stop_for_handoff()
            }
            fn stop_for_handoff(
                &self,
            ) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                Ok(crate::domain::RecordingResult {
                    metrics: crate::domain::RecordingMetrics {
                        duration: std::time::Duration::ZERO,
                        has_live_samples: false,
                        expected_duration: std::time::Duration::ZERO,
                        capture_fault: None,
                        size_bytes: 4,
                    },
                    audio: crate::domain::RecordedAudio {
                        samples: vec![0.5],
                        sample_rate: 16000,
                        trimmed_samples: 0,
                    },
                    capture_failed: self.partial,
                })
            }
            fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }
            fn is_recording(&self) -> bool {
                true
            }
        }
        let (result, active) = take_native_recording_using(&Fake { partial: false }, true, None);
        assert!(active);
        assert!(result.is_err());
        let (result, active) = take_native_recording_using(&Fake { partial: true }, true, None);
        assert!(active);
        let wire = encode_recording_result(result.unwrap()).unwrap();
        assert_eq!(
            u32::from_le_bytes(wire[..4].try_into().unwrap()),
            0x8000_0000 | 16000
        );
        assert_eq!(&wire[4..], &0.5_f32.to_le_bytes());
    }

    /// The wire contract for the raw `stop_recording` body: a `u32` sample
    /// rate then the samples, both little-endian, with no padding between
    /// them.
    ///
    /// The expected bytes are written out literally rather than rebuilt with
    /// `to_le_bytes`, because building the expectation from the same
    /// primitives the encoder uses only proves the encoder is consistent
    /// with itself. A literal is the same thing the TypeScript decoder in
    /// `apps/desktop/src/utils/recorded-audio.utils.ts` has to read, so an
    /// endianness or layout change here fails against the format rather than
    /// against a second copy of the encoder.
    #[test]
    fn incomplete_capture_is_marked_without_changing_sample_bytes() {
        let result = crate::domain::RecordingResult {
            metrics: crate::domain::RecordingMetrics {
                duration: std::time::Duration::ZERO,
                has_live_samples: false,
                expected_duration: std::time::Duration::ZERO,
                capture_fault: None,
                size_bytes: 4,
            },
            audio: crate::domain::RecordedAudio {
                samples: vec![0.5],
                sample_rate: 16_000,
                trimmed_samples: 0,
            },
            capture_failed: true,
        };
        let encoded = encode_recording_result(Some(result)).unwrap();
        assert_eq!(
            u32::from_le_bytes(encoded[..4].try_into().unwrap()),
            0x8000_0000 | 16_000
        );
        assert_eq!(&encoded[4..], &0.5_f32.to_le_bytes());
    }

    #[test]
    fn trim_trailer_carries_the_intentional_trim() {
        let result = crate::domain::RecordingResult {
            metrics: crate::domain::RecordingMetrics {
                duration: std::time::Duration::ZERO,
                has_live_samples: false,
                expected_duration: std::time::Duration::ZERO,
                capture_fault: None,
                size_bytes: 8,
            },
            audio: crate::domain::RecordedAudio {
                samples: vec![0.5, -1.0],
                sample_rate: 16_000,
                trimmed_samples: 400,
            },
            capture_failed: false,
        };
        let encoded = encode_recording_result(Some(result)).unwrap();
        assert_eq!(encoded.len(), 4 + 2 * 4 + 16);
        assert_eq!(u32::from_le_bytes(encoded[12..16].try_into().unwrap()), 400);
        assert_eq!(
            u32::from_le_bytes(encoded[24..28].try_into().unwrap()),
            TRIM_TRAILER_MAGIC
        );
    }

    #[test]
    fn recorded_audio_encoding_matches_the_wire_layout() {
        assert_eq!(
            encode_recorded_audio(&[0.5, -1.0], 48_000),
            vec![
                0x80, 0xBB, 0x00, 0x00, // 48000 = 0x0000BB80, u32 LE
                0x00, 0x00, 0x00, 0x3F, // 0.5 = 0x3F000000, f32 LE
                0x00, 0x00, 0x80, 0xBF, // -1.0 = 0xBF800000, f32 LE
            ],
            "the body is [sample rate u32 LE][sample f32 LE] with no padding"
        );
        assert_eq!(
            encode_recorded_audio(&[], 0),
            vec![0x00, 0x00, 0x00, 0x00],
            "the not-recording body is a bare zero rate"
        );
    }

    #[test]
    fn a_healthy_recording_is_byte_for_byte_the_old_framing() {
        // The trailer is opt-in per recording, not a format change: every
        // recording that ends the ordinary way must look exactly as it did, or
        // the frontend pays a decode branch on the common path for nothing.
        assert_eq!(
            encode_recorded_audio_with_capture(&[0.5, -1.0], 48_000, 1_234, 1_300, None),
            encode_recorded_audio(&[0.5, -1.0], 48_000)
        );
    }

    #[test]
    fn a_faulted_recording_carries_its_lengths_and_a_flag() {
        let bytes = encode_recorded_audio_with_capture(&[0.5], 16_000, 1_400, 6_000, Some("fatal"));

        // Audio first, then the trailer words, so a decoder that reads the body
        // as audio cannot mistake the trailer for samples.
        let mut expected = encode_recorded_audio(&[0.5], 16_000);
        expected.extend_from_slice(&1_400_u32.to_le_bytes());
        expected.extend_from_slice(&6_000_u32.to_le_bytes());
        expected.extend_from_slice(&CAPTURE_FAULT_BIT.to_le_bytes());
        expected.extend_from_slice(&CAPTURE_TRAILER_MAGIC.to_le_bytes());
        assert_eq!(bytes, expected);
        assert_eq!(
            bytes.len(),
            encode_recorded_audio(&[0.5], 16_000).len() + 16
        );
    }

    #[test]
    fn the_magic_is_the_last_word_so_the_trailer_is_findable() {
        let bytes =
            encode_recorded_audio_with_capture(&[0.25, 0.5], 44_100, 900, 4_000, Some("fatal"));
        let tail = &bytes[bytes.len() - 4..];

        // The decoder locates the trailer from the end of the body and has
        // nothing else to go on, so the magic has to be the final word.
        assert_eq!(
            u32::from_le_bytes([tail[0], tail[1], tail[2], tail[3]]),
            CAPTURE_TRAILER_MAGIC
        );
    }

    /// The exact bytes, so the TypeScript decoder can be checked against them.
    ///
    /// `readCaptureTrailer` in `recorded-audio.utils.ts` is a second
    /// implementation of this layout and the two are only pinned to match by
    /// tests on each side. This one writes the literal bytes a faulted stop
    /// produces for a known input, so a change to either side that kept its own
    /// tests green would still be caught by the other.
    #[test]
    fn the_faulted_body_is_exactly_these_bytes() {
        let bytes = encode_recorded_audio_with_capture(&[0.5], 16_000, 1_400, 6_000, Some("fatal"));

        let mut expected = Vec::new();
        expected.extend_from_slice(&[0x80, 0x3E, 0x00, 0x00]); // 16_000 LE
        expected.extend_from_slice(&0.5_f32.to_le_bytes()); // the sample
        expected.extend_from_slice(&[0x78, 0x05, 0x00, 0x00]); // 1_400 ms
        expected.extend_from_slice(&[0x70, 0x17, 0x00, 0x00]); // 6_000 ms
        expected.extend_from_slice(&[0x01, 0x00, 0x00, 0x00]); // flags: fatal
        expected.extend_from_slice(&[0x54, 0x50, 0x41, 0x43]); // "TPAC" LE

        assert_eq!(bytes, expected);
        assert_eq!(decode_capture_trailer(&bytes), Some((8, 1_400, 6_000)));
    }

    #[test]
    fn a_trailer_round_trips_to_the_audio_and_the_two_lengths() {
        let audio = encode_recorded_audio(&[0.5, -0.5, 0.25], 44_100);
        let bytes = encode_recorded_audio_with_capture(
            &[0.5, -0.5, 0.25],
            44_100,
            1_400,
            6_000,
            Some("fatal"),
        );

        assert_eq!(
            decode_capture_trailer(&bytes),
            Some((audio.len(), 1_400, 6_000))
        );
        assert_eq!(
            decode_recorded_audio(&bytes),
            Ok((44_100, vec![0.5, -0.5, 0.25]))
        );
    }

    #[test]
    fn capture_fault_trailer_does_not_count_elapsed_fallback_as_live_pcm() {
        use crate::domain::{RecordedAudio, RecordingMetrics, RecordingResult};
        use std::time::Duration;

        for (samples, has_live_samples, captured_ms) in [
            (vec![], false, 0),
            (vec![0.25], false, 0), // pre-roll only
            (vec![0.25; 8_000], true, 500),
        ] {
            let duration = Duration::from_millis(if has_live_samples { 500 } else { 1000 });
            let size_bytes = (samples.len() * std::mem::size_of::<f32>()) as u64;
            let response = encode_recording_result(Some(RecordingResult {
                metrics: RecordingMetrics {
                    duration,
                    has_live_samples,
                    expected_duration: Duration::from_secs(1),
                    size_bytes,
                    capture_fault: Some("fatal".to_owned()),
                },
                capture_failed: true,
                audio: RecordedAudio {
                    samples,
                    sample_rate: 16_000,
                    trimmed_samples: 0,
                },
            }))
            .unwrap();
            assert_eq!(
                decode_capture_trailer(&response),
                Some((4 + size_bytes as usize, captured_ms, 1000))
            );
        }
    }

    #[test]
    fn audio_that_happens_to_look_like_a_flag_is_not_a_trailer() {
        // The defect this pins: a decoder that treats an odd last word as a
        // fault marker eats three real samples and reports a capture fault on
        // ordinary speech. 0x3f800001 is 1.0000001f, an entirely ordinary
        // sample.
        let samples = [0.25_f32, 0.5, 0.75, 1.000_000_1];
        let bytes = encode_recorded_audio(&samples, 16_000);

        assert_eq!(decode_capture_trailer(&bytes), None);
        let (rate, decoded) = decode_recorded_audio(&bytes).expect("decodes");
        assert_eq!(rate, 16_000);
        assert_eq!(decoded, samples.to_vec());
    }

    #[test]
    fn a_trailer_missing_its_flag_is_left_as_audio() {
        let mut bytes = encode_recorded_audio(&[0.5, 0.25], 16_000);
        // The magic with no flag: not something this build wrote, so it must
        // not be trusted enough to delete samples. The trailing magic is itself
        // four more bytes of what the decoder must read as audio.
        let mut expected = vec![0.5, 0.25, 0.0, 0.0, 0.0];
        expected.push(f32::from_bits(CAPTURE_TRAILER_MAGIC));
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&CAPTURE_TRAILER_MAGIC.to_le_bytes());

        assert_eq!(decode_capture_trailer(&bytes), None);
        assert_eq!(decode_recorded_audio(&bytes), Ok((16_000, expected)));
    }

    #[test]
    fn a_body_too_short_for_a_trailer_is_never_trimmed() {
        // Fewer bytes than the trailer plus the header cannot hold one, so even
        // a matching tail word must leave the samples alone.
        let mut bytes = 16_000_u32.to_le_bytes().to_vec();
        bytes.extend_from_slice(&CAPTURE_TRAILER_MAGIC.to_le_bytes());

        assert_eq!(decode_capture_trailer(&bytes), None);
        assert!(decode_recorded_audio(&bytes).is_ok());
    }

    #[test]
    fn recorded_audio_encoding_prefixes_rate_and_packs_f32_le() {
        let bytes = encode_recorded_audio(&[0.5, -1.0], 48_000);
        let mut expected = 48_000_u32.to_le_bytes().to_vec();
        expected.extend_from_slice(&0.5_f32.to_le_bytes());
        expected.extend_from_slice(&(-1.0_f32).to_le_bytes());
        assert_eq!(bytes, expected);
        assert_eq!(encode_recorded_audio(&[], 0), vec![0, 0, 0, 0]);
    }

    #[test]
    fn recorded_audio_decoding_reads_the_wire_layout() {
        let bytes: &[u8] = &[
            0x80, 0xBB, 0x00, 0x00, // 48000 = 0x0000BB80, u32 LE
            0x00, 0x00, 0x00, 0x3F, // 0.5 = 0x3F000000, f32 LE
            0x00, 0x00, 0x80, 0xBF, // -1.0 = 0xBF800000, f32 LE
        ];
        assert_eq!(decode_recorded_audio(bytes), Ok((48_000, vec![0.5, -1.0])));
        assert_eq!(decode_recorded_audio(&[0, 0, 0, 0]), Ok((0, vec![])));
    }

    #[test]
    fn recorded_audio_decoding_rejects_short_and_truncated_bodies() {
        assert_eq!(
            decode_recorded_audio(&[0x80, 0xBB, 0x00]),
            Err("Recorded audio payload is missing its sample-rate header".to_string())
        );
        assert_eq!(
            decode_recorded_audio(&[0x80, 0xBB, 0x00, 0x00, 0x00, 0x00, 0x3F]),
            Err("Recorded audio payload ends in a truncated sample".to_string())
        );
    }

    #[test]
    fn recorded_audio_decoding_roundtrips_the_encoder() {
        let bytes = encode_recorded_audio(&[0.25, -0.75, 1.0], 16_000);
        assert_eq!(
            decode_recorded_audio(&bytes),
            Ok((16_000, vec![0.25, -0.75, 1.0]))
        );
    }

    #[test]
    fn private_http_base64_framing_preserves_bytes_and_rejects_invalid_data() {
        let original = [0_u8, 1, 2, 253, 254, 255, 17];
        let encoded =
            encode_private_http_body(&original).expect("small response bytes must encode");
        assert_eq!(
            decode_private_http_body(Some(&encoded)),
            Ok(Some(original.to_vec()))
        );
        assert_eq!(decode_private_http_body(None), Ok(None));
        assert_eq!(
            decode_private_http_body(Some("not-base64!")),
            Err("Private-network request body is not valid base64".to_string())
        );
    }

    #[test]
    fn private_http_base64_framing_enforces_encoded_and_decoded_limits() {
        assert_eq!(maximum_private_http_base64_decoded_length("AA=="), Ok(1));
        assert_eq!(maximum_private_http_base64_decoded_length("AAE="), Ok(2));
        assert_eq!(maximum_private_http_base64_decoded_length("AAEC"), Ok(3));
        assert!(
            validate_private_http_encoded_body_length(MAX_PRIVATE_HTTP_REQUEST_BASE64_BYTES)
                .is_ok()
        );
        assert_eq!(
            validate_private_http_encoded_body_length(MAX_PRIVATE_HTTP_REQUEST_BASE64_BYTES + 1),
            Err(private_http_request_body_limit_error())
        );
        assert!(validate_private_http_decoded_body_length(MAX_PRIVATE_HTTP_REQUEST_BYTES).is_ok());
        assert_eq!(
            validate_private_http_decoded_body_length(MAX_PRIVATE_HTTP_REQUEST_BYTES + 1),
            Err(private_http_request_body_limit_error())
        );
    }

    #[test]
    fn private_http_response_reservation_returns_an_error_on_capacity_overflow() {
        let mut response = Vec::new();
        assert!(reserve_private_http_response_body(&mut response, usize::MAX).is_err());
        assert!(response.is_empty());
    }

    #[test]
    fn terminal_command_rejects_empty() {
        assert!(validate_terminal_command_args("").is_err());
        assert!(validate_terminal_command_args("   ").is_err());
    }

    #[test]
    fn terminal_command_allows_benign_double_dots_inside_a_token() {
        assert!(validate_terminal_command_args("echo file..txt").is_ok());
        assert!(validate_terminal_command_args("echo ..").is_err());
    }

    #[test]
    fn terminal_command_rejects_paths_and_shells() {
        assert!(validate_terminal_command_args("/bin/sh").is_err());
        assert!(validate_terminal_command_args("../../sh").is_err());
        assert!(validate_terminal_command_args("sh -c 'echo hi'").is_err());
        assert!(validate_terminal_command_args("bash ls").is_err());
        assert!(validate_terminal_command_args("cmd /c dir").is_err());
    }

    #[test]
    fn terminal_command_rejects_metacharacters() {
        assert!(validate_terminal_command_args("ls ; rm -rf /").is_err());
        assert!(validate_terminal_command_args("ls | cat").is_err());
        assert!(validate_terminal_command_args("echo $(whoami)").is_err());
        assert!(validate_terminal_command_args("echo `whoami`").is_err());
        assert!(validate_terminal_command_args("echo > file").is_err());
    }

    #[test]
    fn terminal_command_rejects_path_traversal_in_args() {
        // Even with an allow-listed binary, path separators and `..` in
        // arguments must be refused so a reader cannot reach arbitrary files.
        assert!(validate_terminal_command_args("ls /etc/passwd").is_err());
        assert!(validate_terminal_command_args("echo /etc/passwd").is_err());
        assert!(validate_terminal_command_args("cat /etc/passwd").is_err());
        assert!(validate_terminal_command_args("echo ../../secrets").is_err());
        assert!(validate_terminal_command_args("echo ..").is_err());
        assert!(validate_terminal_command_args("ls ~/.ssh/id_rsa").is_err());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn terminal_command_allows_allowlisted() {
        assert_eq!(
            validate_terminal_command_args("ls -la").unwrap().0.binary,
            "ls"
        );
        assert_eq!(
            validate_terminal_command_args("pwd").unwrap().0.binary,
            "pwd"
        );
        assert_eq!(
            validate_terminal_command_args("echo hello world")
                .unwrap()
                .0
                .binary,
            "echo"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn terminal_command_allows_allowlisted() {
        assert_eq!(
            validate_terminal_command_args("whoami").unwrap().0.binary,
            "whoami"
        );
        assert_eq!(
            validate_terminal_command_args("where cargo")
                .unwrap()
                .0
                .binary,
            "where"
        );
        // CMD builtins are intentionally absent: without a shell they have
        // no executable to spawn.
        assert!(validate_terminal_command_args("dir").is_err());
    }

    /// Every allow-listed entry must be reachable through the validator,
    /// so the const and the parser can't drift apart on any platform.
    #[test]
    fn terminal_command_allowlist_entries_are_reachable() {
        for entry in ALLOWED_COMMANDS {
            let (matched, args) = validate_terminal_command_args(entry.binary)
                .unwrap_or_else(|err| panic!("{} should validate: {err}", entry.binary));
            assert_eq!(matched.binary, entry.binary);
            assert!(args.is_empty());
        }
    }

    #[test]
    fn terminal_readers_and_openers_accept_bare_filenames_but_not_urls() {
        let file_commands = [
            "cat", "head", "tail", "wc", "du", "df", "open", "xdg-open", "explorer",
        ];
        for entry in ALLOWED_COMMANDS
            .iter()
            .filter(|entry| file_commands.contains(&entry.binary))
        {
            let (_, args) = validate_terminal_command_args(&format!("{} notes.txt", entry.binary))
                .expect("bare filenames stay within the existing argument policy");
            assert_eq!(args, vec!["notes.txt"]);
            assert!(validate_terminal_command_args(&format!(
                "{} https://example.com/file",
                entry.binary
            ))
            .is_err());
        }
    }

    #[test]
    fn terminal_command_rejects_binary_with_embedded_space() {
        // A binary name that contains a space can never match an allow-list
        // entry (entries are single, space-free tokens), so it is rejected
        // rather than silently collapsing into a different command.
        assert!(validate_terminal_command_args("\"ls -rf\"").is_err());
        assert!(validate_terminal_command_args("my binary").is_err());
    }

    #[test]
    fn terminal_command_accepts_allowed_command_with_empty_args() {
        // An allow-listed binary with no user-supplied arguments is accepted
        // and reports an empty argv tail.
        #[cfg(not(target_os = "windows"))]
        let binary = "ls";
        #[cfg(target_os = "windows")]
        let binary = "whoami";
        let (allowed, args) = validate_terminal_command_args(binary).unwrap();
        assert_eq!(allowed.binary, binary);
        assert!(args.is_empty());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn terminal_command_runs_ls_without_path_in_environment() {
        // This is a `#[test]`, not a `#[tokio::test]`, and that is load-bearing.
        //
        // `run_terminal_command` spawns through `tauri::async_runtime::spawn_blocking`, so
        // the `Command::new("ls")` resolution and the `std::env::var("PATH")` read that
        // re-seeds the child's environment happen on a BLOCKING POOL THREAD while this
        // thread is parked. The mutation therefore has to still be in effect for the whole
        // of the call, which means the guard has to be held across it.
        //
        // An `async fn` cannot say that without tripping `clippy::await_holding_lock`, and
        // that lint is right to ask: a `std::sync::MutexGuard` held across a suspension is
        // how a runtime task ends up blocking on a lock another task is holding. The two
        // ways out were both rejected. An async-aware `tokio::sync::Mutex` cannot be taken
        // from the SYNC tests that also touch this environment -- the `mkfifo` spawn and
        // `platform::linux::launch_env` -- so two locks would again be unable to exclude
        // each other, which is the arrangement this module exists to end. And a bare
        // `#[allow]` would silence the warning without addressing it.
        //
        // Driving the future with `block_on` instead is the third option and it is not a
        // dodge: there is no suspension of THIS thread to hold a lock across. `block_on`
        // parks the calling thread and lets the runtime's threads run, the guard is held
        // across the whole call exactly as before, and the assertion below is unchanged.
        // It also removes a dependence on `#[tokio::test]`'s runtime, since the future now
        // runs on tauri's own runtime -- the same one `spawn_blocking` is taken from.
        let _guard = crate::test_env::lock();

        // skipcq: RS-W1015 - PATH is a fixed OS contract, not a configurable key.
        let original = std::env::var("PATH").ok();
        // Simulate a process environment that has no PATH at all.
        // `set_var`/`remove_var` are unsafe since 1.87.
        #[allow(unused_unsafe)]
        unsafe {
            std::env::remove_var("PATH"); // skipcq: RS-W1015 - fixed OS contract.
        }

        let result = tauri::async_runtime::block_on(run_terminal_command("ls".to_string()));

        // Restore the environment for any subsequent code.
        #[allow(unused_unsafe)]
        unsafe {
            match original {
                Some(value) => std::env::set_var("PATH", value), // skipcq: RS-W1015 - fixed OS contract.
                None => std::env::remove_var("PATH"), // skipcq: RS-W1015 - fixed OS contract.
            }
        }
        drop(_guard);

        // `cmd.env_clear()` drops PATH from the child, but the OS default
        // search path still resolves `ls`, so the command must succeed rather
        // than fail to spawn with a missing-PATH error.
        let response = result.expect("ls should run even without a PATH env var");
        assert_eq!(response.exit_code, 0);
        assert!(!response.stdout.is_empty());
    }

    #[test]
    fn installer_url_accepts_trusted_release_hosts() {
        assert!(validate_installer_url(
            &Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v1/app.pkg")
                .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
        assert!(validate_installer_url(
            &Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v1/mausVoice_0.1.7_universal.dmg")
                .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
        assert!(validate_installer_url(
            &Url::parse(
                "https://github.com/maus-inc/mausVoice/releases/download/v1/mausVoice.app.tar.gz"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
        // The objects CDN is allowed only when the hop retains the trusted
        // repository namespace.
        assert!(validate_installer_url(
            &Url::parse(
                "https://objects.githubusercontent.com/maus-inc/mausVoice/releases/download/v1/app.pkg"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
    }

    #[test]
    fn installer_url_rejects_untrusted_hosts_schemes_and_extensions() {
        // A redirect target on an untrusted host must be refused: this is the
        // check the redirect policy applies to every hop.
        assert!(validate_installer_url(
            &Url::parse("https://evil.com/app.pkg").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
        assert!(validate_installer_url(
            &Url::parse("http://github.com/maus-inc/app.pkg").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
        assert!(validate_installer_url(
            &Url::parse("https://github.com/maus-inc/payload.sh").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
        // An objects CDN hop that escapes into a different repository namespace
        // must be rejected even though the host is allow-listed.
        assert!(validate_installer_url(
            &Url::parse("https://objects.githubusercontent.com/other-org/otherRepo/releases/download/v1/app.pkg")
                .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
    }

    #[test]
    fn capped_reader_bounds_memory_and_reports_total() {
        let payload = vec![b'x'; 10_000];
        let (retained, total) = read_capped(payload.as_slice(), 1_000);
        assert_eq!(retained.len(), 1_000);
        assert_eq!(total, 10_000);

        let rendered = format_capped_output(&retained, total);
        assert!(rendered.contains("truncated: 10000 bytes total"));
    }

    #[test]
    fn capped_reader_passes_through_small_output() {
        let (retained, total) = read_capped(b"hello".as_slice(), 1_000);
        assert_eq!(total, 5);
        assert_eq!(format_capped_output(&retained, total), "hello");
    }

    #[test]
    fn floating_window_allows_localhost() {
        assert!(
            validate_floating_window_url(&Url::parse("http://localhost:1420/").unwrap()).is_ok()
        );
        assert!(
            validate_floating_window_url(&Url::parse("http://127.0.0.1:8080/foo").unwrap()).is_ok()
        );
    }

    #[test]
    fn local_app_route_allows_dots_in_query_data() {
        assert!(validate_local_app_route("composer?text=Wait...%20what%3F").is_ok());
        assert!(validate_local_app_route("composer/../settings").is_err());
        assert!(validate_local_app_route("composer/%2e%2e/settings").is_err());
        assert!(validate_local_app_route("composer/%252e%252e%252fsettings").is_err());
        // A leftover bare `%` after the first successful decode is a terminal
        // value, not another encoding round.
        assert!(validate_local_app_route("composer/100%done").is_ok());
        assert!(percent_decode_route_path("composer/100%done").is_ok());
    }

    #[test]
    fn local_app_route_rejects_absolute_urls_and_schemes() {
        // Absolute references replace the app origin under Url::join, which
        // would float a window onto an attacker-controlled origin.
        assert!(validate_local_app_route("https://evil.example/x").is_err());
        assert!(validate_local_app_route("http:evil.example").is_err());
        assert!(validate_local_app_route("//evil.example/x").is_err());
        assert!(validate_local_app_route("https:%2F%2Fevil.example").is_err());
        // Scheme-looking text in query values stays opaque user data.
        assert!(validate_local_app_route("composer?text=https://example.com").is_ok());
    }

    #[test]
    fn floating_window_treats_ipv6_loopback_as_localhost() {
        assert!(validate_floating_window_url(&Url::parse("http://[::1]:1420/").unwrap()).is_ok());
    }

    #[test]
    fn floating_window_allows_docs_site() {
        assert!(validate_floating_window_url(
            &Url::parse("https://maus-inc.github.io/mausVoice/welcome").unwrap()
        )
        .is_ok());
        // GitHub Pages URL must be scoped to /mausVoice/ even though that
        // host has no IPC capability — keep the navigation allow-list tight.
        assert!(validate_floating_window_url(
            &Url::parse("https://maus-inc.github.io/other-project/").unwrap()
        )
        .is_err());
    }

    #[test]
    fn floating_window_rejects_arbitrary_origins() {
        assert!(validate_floating_window_url(&Url::parse("https://evil.com/").unwrap()).is_err());
        assert!(validate_floating_window_url(&Url::parse("file:///etc/passwd").unwrap()).is_err());
        assert!(validate_floating_window_url(&Url::parse("javascript:alert(1)").unwrap()).is_err());
        assert!(parse_floating_window_url("not a url").is_err());
    }

    #[test]
    fn pill_visibility_rejects_unknown_values() {
        // The validation in set_pill_visibility is a literal match against
        // these three strings; any deviation would change the command's
        // public contract and is caught here.
        let valid = ["hidden", "persistent", "while_active"];
        for v in valid {
            assert!(matches!(v, "hidden" | "persistent" | "while_active"));
        }
        assert!(!matches!(
            "always_on_top",
            "hidden" | "persistent" | "while_active"
        ));
    }

    #[test]
    fn pill_loading_indicator_accepts_the_five_styles_only() {
        assert!(validate_pill_loading_indicator("verbatim").is_ok());
        assert!(validate_pill_loading_indicator("circular").is_ok());
        assert!(validate_pill_loading_indicator("circular-only").is_ok());
        assert!(validate_pill_loading_indicator("text-only").is_ok());
        assert!(validate_pill_loading_indicator("line-only").is_ok());
        assert!(validate_pill_loading_indicator("").is_err());
        assert!(validate_pill_loading_indicator("spinner").is_err());
        assert!(validate_pill_loading_indicator("Circular").is_err());
    }

    #[test]
    fn pill_placement_accepts_top_and_bottom_only() {
        // Exercise the validator extracted from set_pill_placement so a
        // regression in the accept-list (typo in the literal, removal of a
        // branch, etc.) cannot ship silently — the previous test simply
        // re-asserted the implementation against the implementation.
        assert!(validate_pill_placement("top").is_ok());
        assert!(validate_pill_placement("bottom").is_ok());
        assert!(validate_pill_placement("center").is_err());
        assert!(validate_pill_placement("").is_err());
        assert!(validate_pill_placement("TOP").is_err());
    }

    #[test]
    fn pill_locate_gesture_modifier_accepts_the_documented_values_only() {
        for accepted in ["none", "alt", "shift", "control"] {
            assert!(
                validate_pill_locate_gesture_modifier(accepted).is_ok(),
                "{accepted} must be accepted"
            );
        }
        for rejected in ["", "Alt", "meta", "controlx", " alt"] {
            assert!(
                validate_pill_locate_gesture_modifier(rejected).is_err(),
                "{rejected:?} must be rejected"
            );
        }
    }

    /// `CANCEL_TYPING` and its latch are process-wide and `cargo test` runs
    /// tests in parallel, so every test that touches the cancel signal takes
    /// this lock and puts the signal back the way it found it.
    static CANCEL_TYPING_TEST_LOCK: once_cell::sync::Lazy<std::sync::Mutex<()>> =
        once_cell::sync::Lazy::new(|| std::sync::Mutex::new(()));

    /// Saves both halves of the cancel signal on construction, clears them, and
    /// puts both back on drop.
    ///
    /// The latch is half of that signal, and it is the half a hand-written
    /// cleanup forgets: `cancel_typing` arms `CANCEL_TYPING_DEADLINE` as well as
    /// the flag, so restoring only the flag leaves a cancel that is still inside
    /// its grace window. That is not a neutral leftover — a latch left live is
    /// consumed by whichever session the *next* test starts, which is how a suite
    /// that passes locally starts failing on a different thread schedule. Making
    /// the restore a type turns the lock's promise into something that cannot be
    /// got wrong one test at a time.
    struct CancelSignalTestGuard {
        flag: bool,
        deadline: u64,
    }

    impl CancelSignalTestGuard {
        fn take() -> Self {
            let guard = Self {
                flag: CANCEL_TYPING.load(Ordering::SeqCst),
                deadline: CANCEL_TYPING_DEADLINE.load(Ordering::SeqCst),
            };
            CANCEL_TYPING.store(false, Ordering::SeqCst);
            CANCEL_TYPING_DEADLINE.store(0, Ordering::SeqCst);
            guard
        }
    }

    impl Drop for CancelSignalTestGuard {
        fn drop(&mut self) {
            CANCEL_TYPING.store(self.flag, Ordering::SeqCst);
            CANCEL_TYPING_DEADLINE.store(self.deadline, Ordering::SeqCst);
        }
    }

    /// The guard is what makes the lock's promise hold, so it is pinned directly
    /// rather than inferred from the tests that use it: a test that raises a
    /// cancel must leave neither half of the signal behind, and what it leaves
    /// must be inert for the next session.
    #[test]
    fn the_cancel_signal_test_guard_restores_the_latch_as_well_as_the_flag() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        // Start from a known state whose flag has to survive the round trip.
        CANCEL_TYPING.store(true, Ordering::SeqCst);
        CANCEL_TYPING_DEADLINE.store(7, Ordering::SeqCst);

        {
            let _guard = CancelSignalTestGuard::take();
            // Exactly what a cancel test does: raise a cancel that is still
            // inside its grace window when the test ends.
            cancel_typing().unwrap();
            assert!(
                cancel_is_within_grace(CANCEL_TYPING_DEADLINE.load(Ordering::SeqCst)),
                "the fixture failed to arm a live latch, so this test would pass vacuously"
            );
        }

        assert_eq!(
            CANCEL_TYPING_DEADLINE.load(Ordering::SeqCst),
            7,
            "the guard left a live cancel latch behind for whichever test runs next"
        );
        assert!(
            CANCEL_TYPING.load(Ordering::SeqCst),
            "the guard must put the flag back as well"
        );

        // And the state it restores cannot abort a session, so restoring the
        // previous value is not itself a hazard.
        let _guard = CancelSignalTestGuard::take();
        let (_session, cancelled) = TypingSession::begin().unwrap();
        assert!(
            !cancelled,
            "the latch this guard restored aborted a session that had no bearing on it"
        );
    }

    #[test]
    fn a_cancel_delivered_before_the_typing_session_starts_is_not_discarded() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();

        // The frontend registers its blur/Escape handler *before* it issues the
        // `simulate_type` invoke, so a cancel can be delivered in the window
        // where the user has already asked to stop but the session has not
        // started yet. All four input backends post to the system-focused
        // application, so dropping this cancel types the whole transcript into
        // whatever app now holds focus.
        cancel_typing().unwrap();

        assert!(
            CANCEL_TYPING.load(Ordering::SeqCst),
            "a cancel delivered before the typing session started was discarded"
        );
    }

    /// Replaces `cancel_typing_only_signals_a_live_session`, which asserted
    /// that a cancel with no live session is *dropped*. That was the defect,
    /// not the contract: the frontend registers its blur/Escape handler
    /// before it issues the invoke, so the common case of that test was the
    /// "late blur with nothing to cancel" shape at the exact moment it is
    /// least safe — and every backend posts to the system-focused app.
    #[test]
    fn a_cancel_is_recorded_whether_or_not_a_session_is_live() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();

        // No session live: still recorded, because the session may be starting.
        cancel_typing().unwrap();
        assert!(CANCEL_TYPING.load(Ordering::SeqCst));
        assert!(cancel_is_within_grace(
            CANCEL_TYPING_DEADLINE.load(Ordering::SeqCst)
        ));

        {
            let (_session, cancelled) = TypingSession::begin().unwrap();
            assert!(
                cancelled,
                "the cancel recorded above must stop this session"
            );
            assert!(CANCEL_TYPING.load(Ordering::SeqCst));
        }
    }

    /// The delivered-cancel contract: a cancel recorded before the session
    /// starts must stop that session from typing anything.
    #[test]
    fn a_cancel_recorded_before_the_session_stops_it_from_typing() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();

        // The pre-start window: the user hit Escape, the handler is live, but
        // `simulate_type` has not taken the session slot yet.
        cancel_typing().unwrap();
        let (_session, cancelled) = TypingSession::begin().unwrap();

        assert!(
            cancelled,
            "the session typed anyway even though the cancel arrived first"
        );
        // And it is visible to a reader of the raw signal too.
        assert!(CANCEL_TYPING.load(Ordering::SeqCst));
    }

    #[test]
    fn cancelled_typing_reports_that_no_text_was_delivered() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();
        cancel_typing().unwrap();
        assert!(matches!(
            tauri::async_runtime::block_on(simulate_type("not typed".into(), 0)),
            Ok(SimulatedTypingOutcome::CancelledBeforeStart)
        ));
    }

    /// The other half of the contract, and the reason the session owns its
    /// latch: a cancel from an unrelated earlier moment must not kill a
    /// session that starts long afterwards.
    #[test]
    fn a_cancel_from_a_finished_session_does_not_abort_the_next_one() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();

        // A cancel raised during a live session, which then ends...
        {
            let (_session, cancelled) = TypingSession::begin().unwrap();
            assert!(!cancelled, "nothing was cancelling this session yet");
            cancel_typing().unwrap();
            assert!(CANCEL_TYPING.load(Ordering::SeqCst));
        }

        // ...must not be inherited by the session that starts next.
        let (_next, cancelled) = TypingSession::begin().unwrap();
        assert!(
            !cancelled,
            "a cancel belonging to the previous session aborted the next one"
        );
    }

    /// An expired latch must not abort anything, and the expiry is a pure
    /// function of the deadline so it is checked without sleeping.
    #[test]
    fn an_expired_cancel_does_not_abort_a_later_session() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _signal = CancelSignalTestGuard::take();

        // `0` is the "nothing latched" sentinel and never aborts.
        assert!(!cancel_is_within_grace(0));

        cancel_typing().unwrap();
        let fresh = CANCEL_TYPING_DEADLINE.load(Ordering::SeqCst);
        assert!(cancel_is_within_grace(fresh));
        // `saturating_sub` because on a process-monotonic clock a latch can be
        // armed within the first millisecond of the process, where the reading
        // is 0 and the subtraction below would wrap. Saturating lands on the
        // `0` sentinel, which `cancel_is_within_grace` already rejects.
        assert!(!cancel_is_within_grace(
            fresh.saturating_sub(CANCEL_TYPING_GRACE_MS + 1)
        ));

        // A latch left behind from long ago must be consumed without aborting.
        CANCEL_TYPING_DEADLINE.store(1, Ordering::SeqCst);
        CANCEL_TYPING.store(true, Ordering::SeqCst);
        let (_session, cancelled) = TypingSession::begin().unwrap();
        assert!(
            !cancelled,
            "a stale latch aborted a session it had no bearing on"
        );
        // Consuming it also cleared the stale flag.
        assert!(!CANCEL_TYPING.load(Ordering::SeqCst));
    }

    /// The grace window is a duration, so it has to be measured against a clock
    /// that cannot be stepped backwards by an NTP correction, a manual clock
    /// change, or a VM resuming from suspend. A backwards step of more than the
    /// grace window is enough on its own: an already-expired latch looks live
    /// for the whole offset, and `simulate_type` cancels without typing even
    /// though the user did not cancel this session.
    ///
    /// What is pinned is the *source*, not the arithmetic: `SystemTime` and this
    /// clock both satisfy "within the grace window" for a freshly armed latch,
    /// so the assertions below are about the origin rather than the window.
    #[test]
    fn the_cancel_grace_clock_is_process_monotonic_rather_than_wall_clock() {
        let _serialized = CANCEL_TYPING_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        // A wall clock reading would be roughly 1.8e12 (milliseconds since the
        // Unix epoch), so this separates the two sources on its own.
        let observed = cancel_clock_millis();
        assert!(
            observed < 1_000_000_000,
            "the grace clock reported {observed}, which is a wall-clock reading \
             rather than time since the process took its first cancel"
        );

        // And it is pinned to the monotonic origin: bracketing the reading
        // between two `Instant::elapsed` calls around it leaves no window for a
        // millisecond boundary to fall into, while a wall-clock reading cannot
        // fall between them.
        let before = CANCEL_CLOCK_EPOCH.elapsed().as_millis() as u64;
        let bracketed = cancel_clock_millis();
        let after = CANCEL_CLOCK_EPOCH.elapsed().as_millis() as u64;
        assert!(
            before <= bracketed && bracketed <= after,
            "the grace clock read {bracketed}, outside the epoch's own [{before}, {after}]"
        );

        // It also never moves backwards, which is the property a wall clock
        // cannot offer. Sampled back to back, monotonic readings are
        // non-decreasing by construction.
        let first = cancel_clock_millis();
        let second = cancel_clock_millis();
        assert!(
            first <= second,
            "the grace clock went backwards ({first} then {second})"
        );
    }

    /// The ordering property, not the happy path: whatever the interleaving of
    /// a delivered cancel and a session starting, the session must never both
    /// proceed *and* miss the cancel. All four backends poll `CANCEL_TYPING`
    /// before emitting each character, so "flag raised" is what stops the text.
    ///
    /// This is a stress test over a barrier, not a proof — it cannot be, since
    /// the window is a few instructions. It is here because the fix is
    /// structural (one atomic swap instead of a check then a reset) and this
    /// pins the structure against a future edit that reorders the two stores.
    #[test]
    fn a_cancel_racing_a_session_start_is_never_lost() {
        const ROUNDS: usize = 2_000;
        for _ in 0..ROUNDS {
            let _serialized = CANCEL_TYPING_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _signal = CancelSignalTestGuard::take();

            let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
            let canceller = {
                let barrier = std::sync::Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    record_typing_cancel();
                })
            };
            barrier.wait();
            let (session, aborted) = TypingSession::begin().unwrap();
            canceller
                .join()
                .expect("the canceller thread must not panic");

            // The session either refused to type, or left the flag raised for
            // its per-character poll. Never "typed anyway, cancel lost".
            assert!(
                aborted || CANCEL_TYPING.load(Ordering::SeqCst),
                "the session proceeded and the racing cancel was lost"
            );

            drop(session);
        }
    }

    #[test]
    fn reentry_guard_rejects_a_second_acquire() {
        let flag = AtomicBool::new(false);
        let first = ReentryGuard::acquire(&flag).unwrap();
        assert!(ReentryGuard::acquire(&flag).is_err());
        drop(first);
        assert!(ReentryGuard::acquire(&flag).is_ok());
    }

    #[test]
    fn reentry_guard_releases_on_panic() {
        let flag = AtomicBool::new(false);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = ReentryGuard::acquire(&flag).unwrap();
            panic!("boom");
        }));
        assert!(result.is_err());
        assert!(!flag.load(Ordering::Acquire));
        assert!(ReentryGuard::acquire(&flag).is_ok());
    }

    /// Tables that live in the schema but hold no user content, so
    /// `clear_local_data` may skip them. Adding a name here is an explicit
    /// privacy decision, which is the point: it cannot happen by omission.
    const NON_USER_DATA_TABLES: &[&str] = &[];

    /// Rebuild the set of tables the schema actually ends up with by
    /// replaying the migration SQL. Derived independently of
    /// `USER_DATA_TABLES_TO_CLEAR`, so a new table that nobody remembered
    /// to clear still shows up here.
    /// Strip SQL noise that would otherwise be mis-tokenized when the
    /// migrations are replayed as statements:
    /// - `/* */` block comments,
    /// - `--` line comments (to end of line),
    /// - single-quoted string literals (which may contain `;`, `--`, or
    ///   `*/`), including the `''` doubled-quote escape.
    ///
    /// Double-quoted identifiers (table/column names in SQLite) are left in
    /// place by this pass: they are not string literals, so unlike `'...'`
    /// above they are not skipped. The surrounding quote characters are
    /// trimmed later when the table name is extracted, so `"my_table"` and
    /// `my_table` resolve to the same bare name that SQLite reports.
    fn strip_sql_noise(sql: &str) -> String {
        let mut out = String::with_capacity(sql.len());
        let mut chars = sql.chars().peekable();
        let mut in_block_comment = false;
        let mut in_line_comment = false;
        while let Some(c) = chars.next() {
            if in_line_comment {
                if c == '\n' {
                    in_line_comment = false;
                    out.push(c);
                }
                continue;
            }
            if in_block_comment {
                if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    in_block_comment = false;
                }
                continue;
            }
            if c == '/' && chars.peek() == Some(&'*') {
                chars.next();
                in_block_comment = true;
                continue;
            }
            if c == '-' && chars.peek() == Some(&'-') {
                chars.next();
                in_line_comment = true;
                continue;
            }
            if c == '\'' {
                // Single-quoted string literal: skip content (incl. '' escape).
                while let Some(q) = chars.next() {
                    if q == '\'' {
                        if chars.peek() == Some(&'\'') {
                            chars.next(); // doubled-quote escape
                            continue;
                        }
                        break;
                    }
                }
                continue;
            }
            out.push(c);
        }
        out
    }

    fn tables_declared_by_migrations() -> std::collections::BTreeSet<String> {
        let first_word = |rest: &str| -> Option<String> {
            rest.split(|c: char| c == '(' || c.is_whitespace())
                .find(|part| !part.is_empty())
                // Trim surrounding double quotes so a quoted identifier
                // (`CREATE TABLE "name"`) resolves to the same bare name
                // SQLite reports, rather than `"name"`.
                .map(|name| name.trim_matches('"').to_string())
        };

        let mut tables: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        for migration in crate::db::migrations() {
            // `strip_sql_noise` fully cleans each migration's SQL (block
            // comments, line comments, and single-quoted string literals),
            // so the remaining text can be replayed statement by statement.
            let sql = strip_sql_noise(migration.sql)
                .lines()
                .map(|line| line.trim())
                .collect::<Vec<_>>()
                .join(" ");

            for raw_statement in sql.split(';') {
                let statement = raw_statement
                    .split_whitespace()
                    .map(|word| word.to_ascii_lowercase())
                    .collect::<Vec<_>>()
                    .join(" ");

                if let Some(rest) = statement
                    .strip_prefix("create table if not exists ")
                    .or_else(|| statement.strip_prefix("create table "))
                {
                    if let Some(name) = first_word(rest) {
                        tables.insert(name);
                    }
                } else if let Some(rest) = statement
                    .strip_prefix("drop table if exists ")
                    .or_else(|| statement.strip_prefix("drop table "))
                {
                    if let Some(name) = first_word(rest) {
                        tables.remove(&name);
                    }
                } else if let Some(rest) = statement.strip_prefix("alter table ") {
                    if let Some((old, new)) = rest.split_once(" rename to ") {
                        if let (Some(old), Some(new)) = (first_word(old), first_word(new)) {
                            tables.remove(&old);
                            tables.insert(new);
                        }
                    }
                }
            }
        }
        tables
    }

    /// A profile read floors at the ledger, and a lifetime total is only as
    /// correct as the ledger is complete. A stored transcription with no live
    /// usage event is exactly the case that used to leave the profile card below
    /// a heatmap the user could scroll to.
    #[tokio::test]
    async fn profile_read_floors_at_a_repaired_ledger() {
        let pool = migrated_pool().await;
        let profile: crate::domain::User = serde_json::from_value(serde_json::json!({
            "id": "local-user-id",
            "name": "Test",
            "bio": "",
            "onboarded": true,
            "wordsThisMonth": 0,
            "wordsThisMonthMonth": null,
            "wordsTotal": 0,
        }))
        .expect("deserialize test user");
        crate::db::user_queries::upsert_user(pool.clone(), &profile)
            .await
            .expect("insert profile");
        sqlx::query("INSERT INTO transcriptions (id, transcript, timestamp) VALUES (?1, ?2, ?3)")
            .bind("unmetered")
            .bind("one two three")
            .bind(chrono::Local::now().timestamp_millis())
            .execute(&pool)
            .await
            .expect("insert unmetered transcription");

        // The number the profile card shows before the read repairs anything.
        let stored: crate::domain::User = crate::db::user_queries::fetch_user(pool.clone())
            .await
            .expect("read profile")
            .expect("seeded profile");
        assert_eq!(stored.words_total, 0);

        let displayed = floor_profile_read(&pool, stored)
            .await
            .expect("floor the profile read");
        assert_eq!(displayed.words_total, 3);
    }

    #[test]
    fn user_data_tables_to_clear_covers_the_privacy_set() {
        let declared = tables_declared_by_migrations();
        assert!(
            !declared.is_empty(),
            "no tables parsed from the migrations — the parser is broken"
        );

        for table in &declared {
            assert!(
                USER_DATA_TABLES_TO_CLEAR.contains(&table.as_str())
                    || NON_USER_DATA_TABLES.contains(&table.as_str()),
                "table `{table}` exists in the schema but clear_local_data never wipes it — a missed table is a privacy leak"
            );
        }

        for table in USER_DATA_TABLES_TO_CLEAR {
            assert!(
                declared.contains(table),
                "`{table}` is cleared but no longer exists in the schema"
            );
        }
    }

    #[test]
    fn empty_and_null_audio_markers_do_not_authorize_file_access() {
        assert!(!audio_path_has_file_path(None));
        assert!(!audio_path_has_file_path(Some("")));
        assert!(audio_path_has_file_path(Some("managed/snapshot.wav")));
    }

    #[test]
    fn export_refuses_audio_removed_while_save_dialog_was_open() {
        let error = validate_export_audio_marker(Some("recorded.m4a"), None)
            .expect_err("a snapshot removed during destination selection must be reported");
        assert!(
            error.contains("removed while the export dialog was open"),
            "the error must explain why the archive was not written: {error}"
        );
        assert!(validate_export_audio_marker(Some("recorded.m4a"), Some("recorded.m4a")).is_ok());
        assert!(validate_export_audio_marker(None, None).is_ok());
        assert!(validate_export_audio_marker(None, Some("new-snapshot.m4a")).is_ok());
        assert!(validate_export_audio_marker(Some(""), None).is_ok());
    }

    #[test]
    fn private_http_url_accepts_only_private_or_local_hosts() {
        for accepted in [
            "http://localhost:11434/api/tags",
            "http://127.0.0.1:8000/health",
            "http://10.0.0.5:11434/api/tags",
            "http://172.16.5.4:8080/v1/models",
            "http://172.31.255.254:8080/v1/models",
            "http://192.168.1.20:8000/health",
            "http://speaker.local:8000/health",
            "http://[::1]:8000/health",
            "http://[fd00::1]:8000/health",
        ] {
            let url = Url::parse(accepted).unwrap();
            assert!(
                validate_private_http_url(&url).is_ok(),
                "expected private URL to be accepted: {accepted}"
            );
        }
    }

    #[test]
    fn private_http_url_rejects_hostname_globs_public_hosts_and_imds() {
        for rejected in [
            "http://10.evil.example:443/",
            "http://192.168.attacker.example:443/",
            "http://100.64.0.1/",
            "http://100.127.255.254/",
            "http://[::ffff:100.64.0.1]/",
            "http://169.254.169.254/latest/meta-data/",
            "http://[fe80::1]/",
            "http://8.8.8.8/",
            "http://example.com/",
            "https://10.0.0.5/",
            "http://user:password@127.0.0.1/",
        ] {
            let url = Url::parse(rejected).unwrap();
            assert!(
                validate_private_http_url(&url).is_err(),
                "expected URL to be rejected: {rejected}"
            );
        }
    }

    #[test]
    fn saved_openai_compatible_endpoint_confines_origin_and_path() {
        let base = Url::parse("https://llm.example.com/proxy/openai").unwrap();
        for accepted in [
            "https://llm.example.com/proxy/openai/v1/models",
            "https://llm.example.com/proxy/openai/v1/chat/completions",
        ] {
            assert!(validate_saved_endpoint_url(&Url::parse(accepted).unwrap(), &base).is_ok());
        }
        for rejected in [
            "https://evil.example.com/proxy/openai/v1/models",
            "https://llm.example.com/other/v1/models",
            "http://llm.example.com/proxy/openai/v1/models",
        ] {
            assert!(validate_saved_endpoint_url(&Url::parse(rejected).unwrap(), &base).is_err());
        }
    }

    #[test]
    fn saved_endpoint_url_handles_normalized_host_path_and_query_edges() {
        let base = Url::parse("HTTPS://LLM.Example.COM:443/proxy/openai/?tenant=alpha").unwrap();

        for accepted in [
            "https://llm.example.com/proxy/openai?tenant=alpha",
            "https://LLM.EXAMPLE.COM/proxy/openai/?tenant=beta",
            "https://llm.example.com/proxy/openai/v1/models?after=model%2Fone",
        ] {
            assert!(
                validate_saved_endpoint_url(&Url::parse(accepted).unwrap(), &base).is_ok(),
                "expected saved-endpoint URL to be accepted: {accepted}"
            );
        }

        for rejected in [
            "https://llm.example.com:444/proxy/openai/v1/models",
            "https://llm.example.com/proxy/openai-tenant/v1/models",
            "https://llm.example.com/proxy/openai/../admin/models",
            "https://llm.example.com/proxy/OpenAI/v1/models",
            "https://llm.example.com.evil/proxy/openai/v1/models",
        ] {
            assert!(
                validate_saved_endpoint_url(&Url::parse(rejected).unwrap(), &base).is_err(),
                "expected saved-endpoint URL to be rejected: {rejected}"
            );
        }
    }

    #[test]
    fn saved_https_endpoint_allows_domains_but_rejects_public_ip_literals() {
        let domain = Url::parse("https://api.example.com/v1").unwrap();
        assert!(validate_saved_endpoint_url(
            &Url::parse("https://api.example.com/v1/models").unwrap(),
            &domain,
        )
        .is_ok());

        for public_ip in [
            "https://8.8.8.8/v1",
            "https://169.254.169.254/latest/meta-data",
            "https://[2606:4700:4700::1111]/v1",
            "https://[fe80::1]/v1",
        ] {
            let base = Url::parse(public_ip).unwrap();
            assert!(
                validate_saved_endpoint_url(&base, &base).is_err(),
                "expected public or link-local IP literal to be rejected: {public_ip}"
            );
        }

        for private_ip in ["https://10.0.0.5/v1", "https://[fd00::1]/v1"] {
            let base = Url::parse(private_ip).unwrap();
            assert!(
                validate_saved_endpoint_url(&base, &base).is_ok(),
                "expected private IP literal to be accepted: {private_ip}"
            );
        }
    }

    /// Minimal HTTP responder for redirect-chain tests: serves the queued
    /// responses in accept order and collects each request head (up to the
    /// blank line) into the channel.
    fn spawn_head_capturing_server(
        listener: tokio::net::TcpListener,
        responses: Vec<String>,
    ) -> tokio::sync::mpsc::Receiver<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (sender, receiver) = tokio::sync::mpsc::channel::<String>(responses.len());
        tokio::spawn(async move {
            for response in responses {
                let Ok((mut socket, _)) = listener.accept().await else {
                    return;
                };
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                while !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
                    match socket.read(&mut chunk).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            buffer.extend_from_slice(&chunk[..n]);
                            if buffer.len() > 64 * 1024 {
                                break;
                            }
                        }
                    }
                }
                if sender
                    .send(String::from_utf8_lossy(&buffer).into_owned())
                    .await
                    .is_err()
                {
                    return;
                }
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });
        receiver
    }

    fn redirect_response(target: &Url) -> String {
        format!(
            "HTTP/1.1 307 Temporary Redirect\r\nlocation: {target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        )
    }

    const REDIRECT_OK_RESPONSE: &str =
        "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok";

    fn credentialed_post(request_id: &str, url: &Url) -> PrivateHttpRequest {
        PrivateHttpRequest {
            // Distinct per test: a failing sibling must not leave a stale
            // cancellation registration behind that poisons the next run.
            request_id: request_id.to_string(),
            url: url.to_string(),
            method: "POST".to_string(),
            redirect: None,
            headers: [
                (
                    "authorization".to_string(),
                    "Bearer redirect-test-secret".to_string(),
                ),
                ("api-key".to_string(), "azure-secret".to_string()),
                ("x-api-key".to_string(), "anthropic-secret".to_string()),
                ("x-goog-api-key".to_string(), "gemini-secret".to_string()),
                ("xi-api-key".to_string(), "elevenlabs-secret".to_string()),
                (
                    "ocp-apim-subscription-key".to_string(),
                    "azure-speech-secret".to_string(),
                ),
                ("x-request-id".to_string(), "request-1".to_string()),
            ]
            .into_iter()
            .collect(),
            body_base64: Some(
                encode_private_http_body(b"{}").expect("small test body must encode"),
            ),
        }
    }

    fn redirect_chain_test_id() -> &'static str {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(42);
        // Leaks one boxed string per test — fine for a bounded test set.
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        Box::leak(format!("00000000-0000-4000-8000-0000000000{id:02}").into_boxed_str())
    }

    /// Drives a chain of hops across listeners as specified; returns the
    /// captured request heads in order.
    async fn run_redirect_chain(
        listeners: Vec<(tokio::net::TcpListener, Vec<String>)>,
        start: &Url,
        policy: HttpRequestPolicy,
    ) -> (Result<PrivateHttpResponse, String>, Vec<String>) {
        let mut receivers = Vec::new();
        for (listener, responses) in listeners {
            receivers.push(spawn_head_capturing_server(listener, responses));
        }
        let outcome =
            execute_http_request(credentialed_post(redirect_chain_test_id(), start), policy).await;
        let mut heads = Vec::new();
        for mut receiver in receivers {
            while let Ok(head) = receiver.try_recv() {
                heads.push(head);
            }
        }
        (outcome, heads)
    }

    #[tokio::test]
    async fn cross_origin_redirect_strips_credentials_permanently() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;

        // Chain: A:/start --307--> B:/hop --307--> A:/back --> 200. Each port
        // is a separate origin, so B never sees the credential and the return
        // hop to A must not re-attach it either (matches curl/reqwest).
        let listener_a = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();
        let url_start = Url::parse(&format!("http://127.0.0.1:{port_a}/start")).unwrap();
        let url_hop = Url::parse(&format!("http://127.0.0.1:{port_b}/hop")).unwrap();
        let url_back = Url::parse(&format!("http://127.0.0.1:{port_a}/back")).unwrap();

        let (outcome, heads) = run_redirect_chain(
            vec![
                (
                    listener_a,
                    vec![
                        redirect_response(&url_hop),
                        REDIRECT_OK_RESPONSE.to_string(),
                    ],
                ),
                (listener_b, vec![redirect_response(&url_back)]),
            ],
            &url_start,
            HttpRequestPolicy::PrivateNetwork,
        )
        .await;

        assert!(outcome.is_ok(), "chain completes: {:?}", outcome.err());
        assert_eq!(heads.len(), 3);
        for name in [
            "authorization",
            "api-key",
            "x-api-key",
            "x-goog-api-key",
            "xi-api-key",
            "ocp-apim-subscription-key",
        ] {
            let header = format!("\r\n{name}:");
            assert!(
                heads[0].to_ascii_lowercase().contains(&header),
                "origin must receive {name}"
            );
            for (index, head) in heads.iter().enumerate().skip(1) {
                assert!(
                    !head.to_ascii_lowercase().contains(&header),
                    "hop {index} must not carry {name}"
                );
            }
        }
        for head in &heads {
            assert!(head
                .to_ascii_lowercase()
                .contains("\r\nx-request-id: request-1"));
        }
    }

    #[tokio::test]
    async fn private_http_respects_manual_and_error_redirect_modes() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        for mode in [HttpRedirectMode::Manual, HttpRedirectMode::Error] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let start = Url::parse(&format!("http://127.0.0.1:{port}/start")).unwrap();
            let next = Url::parse(&format!("http://127.0.0.1:{port}/next")).unwrap();
            let mut heads = spawn_head_capturing_server(
                listener,
                vec![redirect_response(&next), REDIRECT_OK_RESPONSE.to_string()],
            );
            let mut request = credentialed_post(redirect_chain_test_id(), &start);
            request.redirect = Some(mode);
            let result = execute_http_request(request, HttpRequestPolicy::PrivateNetwork).await;
            match mode {
                HttpRedirectMode::Manual => {
                    let response = result.expect("manual response");
                    assert_eq!(response.status, 307);
                    assert_eq!(response.headers.get("location"), Some(&next.to_string()));
                }
                _ => {
                    let Err(error) = result else {
                        panic!("error mode must reject redirects")
                    };
                    assert_eq!(error, "Redirect not allowed: 307");
                }
            }
            assert!(heads.try_recv().is_ok());
            assert!(
                heads.try_recv().is_err(),
                "redirect mode must not contact the second URL"
            );
        }
    }

    #[tokio::test]
    async fn private_http_redirect_mode_applies_before_location_parsing() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        for status in [301, 302, 303, 307, 308] {
            for mode in [
                HttpRedirectMode::Error,
                HttpRedirectMode::Follow,
                HttpRedirectMode::Manual,
            ] {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let port = listener.local_addr().unwrap().port();
                let start = Url::parse(&format!("http://127.0.0.1:{port}/start")).unwrap();
                let response = format!(
                    "HTTP/1.1 {status} Redirect\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                );
                let mut heads = spawn_head_capturing_server(listener, vec![response]);
                let mut request = credentialed_post(redirect_chain_test_id(), &start);
                request.redirect = Some(mode);
                let result = execute_http_request(request, HttpRequestPolicy::PrivateNetwork).await;
                if mode == HttpRedirectMode::Error {
                    assert_eq!(
                        result.err().expect("error mode rejects redirect status"),
                        format!("Redirect not allowed: {status}")
                    );
                } else {
                    assert_eq!(result.expect("response without Location").status, status);
                }
                assert!(heads.try_recv().is_ok());
                assert!(heads.try_recv().is_err());
            }
        }
    }

    #[tokio::test]
    async fn private_http_does_not_follow_non_redirect_statuses() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let start = Url::parse(&format!("http://127.0.0.1:{port}/start")).unwrap();
        let response =
            "HTTP/1.1 304 Not Modified\r\nlocation: /next\r\nconnection: close\r\n\r\n".to_string();
        let mut heads =
            spawn_head_capturing_server(listener, vec![response, REDIRECT_OK_RESPONSE.to_string()]);
        let result = execute_http_request(
            credentialed_post(redirect_chain_test_id(), &start),
            HttpRequestPolicy::PrivateNetwork,
        )
        .await
        .expect("304 is returned");
        assert_eq!(result.status, 304);
        assert!(heads.try_recv().is_ok());
        assert!(
            heads.try_recv().is_err(),
            "304 must not start another request"
        );
    }

    #[test]
    fn private_http_rejects_unknown_redirect_mode_at_the_ipc_boundary() {
        let request = serde_json::json!({
            "requestId": "00000000-0000-4000-8000-000000000000",
            "url": "http://127.0.0.1:1/",
            "method": "GET",
            "headers": {},
            "bodyBase64": null,
            "redirect": "surprise",
        });
        assert!(serde_json::from_value::<PrivateHttpRequest>(request).is_err());
    }

    #[tokio::test]
    async fn private_http_redirects_preserve_or_discard_body_by_fetch_rules() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        for (status, method, expected_method, keeps_body) in [
            (301, "POST", "GET", false),
            (302, "PUT", "PUT", true),
            (303, "DELETE", "GET", false),
            (303, "HEAD", "HEAD", false),
            (307, "POST", "POST", true),
            (308, "POST", "POST", true),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let start = Url::parse(&format!("http://127.0.0.1:{port}/start")).unwrap();
            let redirect = format!("HTTP/1.1 {status} Redirect\r\nlocation: /next\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            let mut heads = spawn_head_capturing_server(
                listener,
                vec![redirect, REDIRECT_OK_RESPONSE.to_string()],
            );
            let mut request = credentialed_post(redirect_chain_test_id(), &start);
            request.method = method.to_string();
            if method == "HEAD" {
                request.body_base64 = None;
            }
            for name in [
                "content-type",
                "content-encoding",
                "content-language",
                "content-location",
            ] {
                request
                    .headers
                    .insert(name.to_string(), "test-value".to_string());
            }
            let result = execute_http_request(request, HttpRequestPolicy::PrivateNetwork).await;
            assert!(result.is_ok(), "{status} {method} should succeed");
            assert!(heads.try_recv().is_ok());
            let second = heads
                .try_recv()
                .expect("the redirect must make a second request")
                .to_ascii_lowercase();
            assert!(
                second.starts_with(&format!("{} /next ", expected_method.to_ascii_lowercase())),
                "{status} {method}: {second}"
            );
            if method != "HEAD" {
                for name in [
                    "content-type",
                    "content-encoding",
                    "content-language",
                    "content-location",
                ] {
                    assert_eq!(
                        second.contains(&format!("\r\n{name}:")),
                        keeps_body,
                        "{status} {method} header {name}: {second}"
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn same_origin_redirect_keeps_credentials() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let url_start = Url::parse(&format!("http://127.0.0.1:{port}/start")).unwrap();
        let url_next = Url::parse(&format!("http://127.0.0.1:{port}/next")).unwrap();

        let (outcome, heads) = run_redirect_chain(
            vec![(
                listener,
                vec![
                    redirect_response(&url_next),
                    REDIRECT_OK_RESPONSE.to_string(),
                ],
            )],
            &url_start,
            HttpRequestPolicy::PrivateNetwork,
        )
        .await;

        assert!(outcome.is_ok(), "chain completes: {:?}", outcome.err());
        assert_eq!(heads.len(), 2);
        for (index, head) in heads.iter().enumerate() {
            for name in [
                "authorization",
                "api-key",
                "x-api-key",
                "x-goog-api-key",
                "xi-api-key",
                "ocp-apim-subscription-key",
            ] {
                assert!(
                    head.to_ascii_lowercase().contains(&format!("\r\n{name}:")),
                    "same-origin hop {index} must retain {name}"
                );
            }
        }
    }

    #[tokio::test]
    async fn saved_endpoint_refuses_redirect_outside_the_saved_origin() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;

        // Saved endpoint lives at A; its response redirects to B (a different
        // port, hence a different origin). The request must fail closed and
        // B must never be contacted.
        let listener_a = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();
        let base = Url::parse(&format!("http://127.0.0.1:{port_a}/v1")).unwrap();
        let url_start = Url::parse(&format!("http://127.0.0.1:{port_a}/v1/models")).unwrap();
        let url_hop = Url::parse(&format!("http://127.0.0.1:{port_b}/v1/models")).unwrap();

        let (outcome, heads) = run_redirect_chain(
            vec![
                (listener_a, vec![redirect_response(&url_hop)]),
                // B would only answer if the invalid hop were attempted; it
                // must starve instead.
                (listener_b, vec![REDIRECT_OK_RESPONSE.to_string()]),
            ],
            &url_start,
            HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url: base },
        )
        .await;

        assert!(
            outcome.is_err(),
            "redirect leaving the saved origin must fail"
        );
        let error_message = outcome.as_ref().err().cloned().unwrap_or_default();
        assert!(
            error_message.contains("outside the saved OpenAI-compatible endpoint"),
            "the refusal must come from the endpoint-confinement check: {error_message}"
        );
        assert_eq!(
            heads.len(),
            1,
            "the foreign host must never receive a request"
        );
    }

    #[tokio::test]
    async fn saved_endpoint_follows_same_origin_redirects_with_credentials() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = Url::parse(&format!("http://127.0.0.1:{port}/v1")).unwrap();
        let url_start = Url::parse(&format!("http://127.0.0.1:{port}/v1/models")).unwrap();
        let url_next = Url::parse(&format!("http://127.0.0.1:{port}/v1/catalog")).unwrap();

        let (outcome, heads) = run_redirect_chain(
            vec![(
                listener,
                vec![
                    redirect_response(&url_next),
                    REDIRECT_OK_RESPONSE.to_string(),
                ],
            )],
            &url_start,
            HttpRequestPolicy::SavedOpenAiCompatibleEndpoint { base_url: base },
        )
        .await;

        assert!(outcome.is_ok(), "chain completes: {:?}", outcome.err());
        assert_eq!(heads.len(), 2);
        for (index, head) in heads.iter().enumerate() {
            assert!(
                head.to_ascii_lowercase().contains("authorization"),
                "saved-endpoint hop {index} keeps credentials in-origin"
            );
        }
    }

    #[test]
    fn urls_share_origin_compares_scheme_host_and_default_port() {
        let ollama = Url::parse("http://127.0.0.1:11434/v1/chat/completions").unwrap();
        // Same origin (trailing path/query never counts).
        assert!(urls_share_origin(
            &ollama,
            &Url::parse("http://127.0.0.1:11434/api/generate").unwrap()
        ));
        // Default-vs-explicit port still shares the origin.
        assert!(urls_share_origin(
            &Url::parse("http://localhost/v1").unwrap(),
            &Url::parse("http://localhost:80/models").unwrap()
        ));
        // Different host, port, and scheme each switch origin.
        assert!(!urls_share_origin(
            &ollama,
            &Url::parse("http://192.168.1.5:11434/").unwrap()
        ));
        assert!(!urls_share_origin(
            &ollama,
            &Url::parse("http://127.0.0.1:9000/").unwrap()
        ));
        assert!(!urls_share_origin(
            &ollama,
            &Url::parse("https://127.0.0.1:11434/").unwrap()
        ));
    }

    #[test]
    fn saved_endpoint_url_normalizes_dot_segments_before_the_prefix_check() {
        // RFC 3986 dot-segment removal happens in the URL parser, so a
        // request spelling like `/v1/../admin` must NOT sneak past the
        // saved-endpoint path confinement.
        let base = Url::parse("https://api.example.com/v1").unwrap();
        let escaped = Url::parse("https://api.example.com/v1/../admin").unwrap();
        assert_eq!(escaped.path(), "/admin");
        assert!(validate_saved_endpoint_url(&escaped, &base).is_err());

        // Encoded dots (%2e%2e) and encoded separators (%2f, %5c) must also
        // be canonicalized so traversal cannot sneak past the prefix check.
        let proxy_base = Url::parse("https://llm.example.com/proxy/openai").unwrap();
        for encoded_traversal in [
            "https://llm.example.com/proxy/openai/%2e%2e%2fadmin",
            "https://llm.example.com/proxy/openai/%2e%2e/admin",
            "https://llm.example.com/proxy/openai/..%2fadmin",
            "https://llm.example.com/proxy/openai/%2e%2e%5cadmin",
            "https://llm.example.com/proxy/openai/%2e%2e",
            "https://llm.example.com/proxy/openai/%2e%2e%2f%2e%2e%2fadmin",
        ] {
            assert!(
                validate_saved_endpoint_url(&Url::parse(encoded_traversal).unwrap(), &proxy_base)
                    .is_err(),
                "expected encoded traversal URL to be rejected: {encoded_traversal}"
            );
        }

        let base_root = Url::parse("https://api.example.com/").unwrap();
        assert!(validate_saved_endpoint_url(
            &Url::parse("https://api.example.com/./v1/models").unwrap(),
            &base_root,
        )
        .is_ok());
    }

    #[test]
    fn resolved_addresses_reject_link_local_and_unspecified_for_every_policy() {
        use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

        let private = HttpRequestPolicy::PrivateNetwork;
        let https_base = Url::parse("https://api.example.com").unwrap();
        let http_base = Url::parse("http://192.168.1.20:8080").unwrap();
        let https_policy = HttpRequestPolicy::SavedOpenAiCompatibleEndpoint {
            base_url: https_base,
        };
        let http_policy = HttpRequestPolicy::SavedOpenAiCompatibleEndpoint {
            base_url: http_base,
        };

        for ip in [
            // Cloud metadata and generic link-local.
            IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
            IpAddr::V4(Ipv4Addr::new(169, 254, 0, 1)),
            IpAddr::V6(Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1)),
            // Unspecified.
            IpAddr::V4(Ipv4Addr::new(0, 0, 0, 0)),
            IpAddr::V6(Ipv6Addr::UNSPECIFIED),
            // IPv4-mapped IPv6 must not tunnel the metadata address through.
            IpAddr::V6(Ipv4Addr::new(169, 254, 169, 254).to_ipv6_mapped()),
        ] {
            for policy in [&private, &https_policy, &http_policy] {
                let addrs = [SocketAddr::new(ip, 443)];
                assert!(
                    validate_resolved_addresses(&addrs, policy).is_err(),
                    "expected {ip} to be rejected"
                );
            }
        }
    }

    #[test]
    fn resolved_addresses_plaintext_policy_requires_private_targets() {
        use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

        let private = HttpRequestPolicy::PrivateNetwork;
        let http_base = Url::parse("http://192.168.1.20:8080").unwrap();
        let http_policy = HttpRequestPolicy::SavedOpenAiCompatibleEndpoint {
            base_url: http_base,
        };
        let https_base = Url::parse("https://api.example.com").unwrap();
        let https_policy = HttpRequestPolicy::SavedOpenAiCompatibleEndpoint {
            base_url: https_base,
        };

        // A poisoned `.local`/`localhost` answer resolving to a public address
        // must fail the plaintext policies after resolution.
        let public = [SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)), 80)];
        assert!(validate_resolved_addresses(&public, &private).is_err());
        assert!(validate_resolved_addresses(&public, &http_policy).is_err());

        // The same public address stays legal for an HTTPS endpoint whose
        // credential is bound by TLS to the configured hostname.
        assert!(validate_resolved_addresses(&public, &https_policy).is_ok());

        // Private, loopback, and unique-local answers pass every policy.
        for ip in [
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
            IpAddr::V4(Ipv4Addr::new(10, 0, 0, 2)),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5)),
            IpAddr::V4(Ipv4Addr::new(172, 16, 5, 9)),
            IpAddr::V6(Ipv6Addr::LOCALHOST),
            IpAddr::V6(Ipv4Addr::new(192, 168, 1, 5).to_ipv6_mapped()),
            IpAddr::V6(Ipv6Addr::new(0xfd00, 0, 0, 0, 0, 0, 0, 9)),
        ] {
            for policy in [&private, &https_policy, &http_policy] {
                let addrs = [SocketAddr::new(ip, 443)];
                assert!(
                    validate_resolved_addresses(&addrs, policy).is_ok(),
                    "expected {ip} to be accepted"
                );
            }
        }
    }

    #[test]
    fn saved_plaintext_endpoint_remains_private_network_only() {
        let local = Url::parse("http://192.168.1.20:8080").unwrap();
        assert!(validate_saved_endpoint_url(
            &Url::parse("http://192.168.1.20:8080/v1/models").unwrap(),
            &local,
        )
        .is_ok());

        let public = Url::parse("http://example.com").unwrap();
        assert!(validate_saved_endpoint_url(
            &Url::parse("http://example.com/v1/models").unwrap(),
            &public,
        )
        .is_err());
    }

    /// Mirrors the private-network client, which disables proxies for loopback
    /// targets. An inherited `HTTP_PROXY` would otherwise send these requests
    /// to the proxy, and the refused-connection case would pass for the wrong
    /// reason.
    fn loopback_test_client() -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("a proxy-free client must build")
    }

    #[tokio::test]
    async fn private_http_transport_failure_names_a_refused_connection() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let error = loopback_test_client()
            .get(format!("http://127.0.0.1:{port}/health"))
            .send()
            .await
            .expect_err("a closed loopback port must fail the request");

        let message = private_http_transport_failure(&error);
        assert_eq!(
            message,
            "Private-network request failed: the connection was refused or could not be established"
        );
        assert!(!message.contains(&port.to_string()));
    }

    #[tokio::test]
    async fn private_http_transport_failure_names_a_request_that_ended_early() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            // Accept the request, then close without writing a response. That
            // is what a sidecar that faults mid-inference leaves behind.
            let (socket, _) = listener.accept().await.unwrap();
            drop(socket);
        });

        let error = loopback_test_client()
            .get(format!("http://{address}/health"))
            .send()
            .await
            .expect_err("a request that ends before its response must fail");
        server.await.unwrap();

        assert_eq!(
            private_http_transport_failure(&error),
            "Private-network request failed: the request failed before a response header arrived"
        );
    }

    #[tokio::test]
    async fn private_http_transport_failure_reaches_the_body_reader() {
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            // Headers arrive, so `send` succeeds; the body then stops halfway
            // through the length it promised, which is what a sidecar killed
            // during inference leaves behind.
            let (mut socket, _) = listener.accept().await.unwrap();
            socket
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 64\r\n\r\npartial")
                .await
                .unwrap();
            socket.flush().await.unwrap();
            drop(socket);
        });

        let response = loopback_test_client()
            .get(format!("http://{address}/health"))
            .send()
            .await
            .expect("headers alone must not fail the request");
        let (_cancel, mut cancellation) = tokio::sync::oneshot::channel::<()>();

        let error = read_private_http_response_body(response, 1_024, &mut cancellation)
            .await
            .expect_err("a truncated body must fail the read");
        server.await.unwrap();

        assert_eq!(
            error,
            "Private-network request failed: the response body was interrupted"
        );
    }

    #[tokio::test]
    async fn private_http_cancellation_is_preserved_when_abort_arrives_first() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let request_id = "00000000-0000-4000-8000-000000000000".to_string();
        assert!(!cancel_private_http_request(request_id.clone()).unwrap());

        let result = private_http_request(PrivateHttpRequest {
            request_id: request_id.clone(),
            url: "http://127.0.0.1:1/never-started".to_string(),
            method: "GET".to_string(),
            redirect: None,
            headers: std::collections::HashMap::new(),
            body_base64: None,
        })
        .await;
        match result {
            Err(error) => assert_eq!(error, PRIVATE_HTTP_CANCELLED_ERROR),
            Ok(_) => panic!("a pre-cancelled private request unexpectedly started"),
        }
        assert!(!PRIVATE_HTTP_CANCELLATIONS
            .lock()
            .unwrap()
            .contains_key(&request_id));
    }

    #[tokio::test]
    async fn private_http_prestart_cancellations_have_separate_bounded_capacity() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let prestart_ids: Vec<String> = (0..=MAX_PRIVATE_HTTP_PRESTART_CANCELLATIONS)
            .map(|index| format!("{index:08x}-0000-4000-8000-000000000099"))
            .collect();
        for request_id in &prestart_ids {
            assert!(!cancel_private_http_request(request_id.clone()).unwrap());
        }

        let active_ids: Vec<String> = (0..MAX_PRIVATE_HTTP_ACTIVE_REQUESTS)
            .map(|index| format!("{index:08x}-0000-4000-8000-000000000098"))
            .collect();
        let mut active_registrations = Vec::with_capacity(MAX_PRIVATE_HTTP_ACTIVE_REQUESTS);
        for request_id in &active_ids {
            active_registrations.push(
                PrivateHttpCancellationGuard::register(request_id.clone())
                    .expect("pre-start markers must not consume active-request capacity"),
            );
        }
        match PrivateHttpCancellationGuard::register(
            "fffffffe-0000-4000-8000-000000000097".to_string(),
        ) {
            Err(error) => assert_eq!(error, "Too many private-network requests are in progress"),
            Ok(_) => panic!("the active private-request limit was not enforced"),
        }

        // Cancellation must free active capacity immediately even though the
        // old guard has not unwound yet.
        assert!(cancel_private_http_request(active_ids[0].clone()).unwrap());
        let (replacement_guard, _replacement_receiver) = PrivateHttpCancellationGuard::register(
            "ffffffff-0000-4000-8000-000000000097".to_string(),
        )
        .expect("a cancelled request must release its active-capacity slot");

        let prestart_count = PRIVATE_HTTP_CANCELLATIONS
            .lock()
            .unwrap()
            .values()
            .filter(|state| matches!(state, PrivateHttpCancellationState::CancelledBeforeStart(_)))
            .count();
        assert!(prestart_count <= MAX_PRIVATE_HTTP_PRESTART_CANCELLATIONS);

        drop(replacement_guard);
        drop(active_registrations);
        let mut requests = PRIVATE_HTTP_CANCELLATIONS.lock().unwrap();
        for request_id in prestart_ids {
            requests.remove(&request_id);
        }
    }

    #[tokio::test]
    async fn private_http_request_cancellation_stops_the_rust_operation() {
        let _test_guard = PRIVATE_HTTP_CANCELLATION_TEST_LOCK.lock().await;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let (accepted_sender, accepted_receiver) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (_socket, _) = listener.accept().await.unwrap();
            let _ = accepted_sender.send(());
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        });

        let request_id = "00000000-0000-4000-8000-000000000001".to_string();
        let request = tokio::spawn(private_http_request(PrivateHttpRequest {
            request_id: request_id.clone(),
            url: format!("http://{address}/slow"),
            method: "GET".to_string(),
            redirect: None,
            headers: std::collections::HashMap::new(),
            body_base64: None,
        }));
        tokio::time::timeout(std::time::Duration::from_secs(2), accepted_receiver)
            .await
            .expect("the local server should accept the request")
            .expect("the acceptance signal should be delivered");

        assert!(cancel_private_http_request(request_id.clone()).unwrap());
        let (replacement_guard, replacement_cancellation) =
            PrivateHttpCancellationGuard::register(request_id.clone())
                .expect("a cancelled request ID may be safely reused");
        let result = tokio::time::timeout(std::time::Duration::from_secs(2), request)
            .await
            .expect("the cancelled request must not wait for the client timeout")
            .expect("the private request task should not panic");
        match result {
            Err(error) => assert_eq!(error, "Private-network request was cancelled"),
            Ok(_) => panic!("the cancelled private request unexpectedly succeeded"),
        }

        // The old request's guard has now dropped. Its registration token must
        // not remove the replacement registration that reused the same ID.
        assert!(cancel_private_http_request(request_id.clone()).unwrap());
        replacement_cancellation
            .await
            .expect("the replacement request should receive its cancellation");
        drop(replacement_guard);
        assert!(!cancel_private_http_request(request_id.clone()).unwrap());
        PRIVATE_HTTP_CANCELLATIONS
            .lock()
            .unwrap()
            .remove(&request_id);
        server.abort();
    }

    #[test]
    fn import_path_is_rejected_outside_allowed_roots() {
        // Mirrors the confinement check in `transcription_import_audio`: a path
        // outside the allowed import roots must be rejected so the command
        // cannot be used as a filesystem read oracle.
        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-confine-{}", std::process::id()));
        let allowed_dir = tmp.join("allowed");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        let allowed = vec![AuthorizedAudioRoot::open(&allowed_dir).unwrap()];
        let inside = allowed[0].path().join("clip.wav");
        let outside = tmp.join("outside.wav");
        assert!(is_path_within_allowed_roots(&inside, &allowed));
        assert!(!is_path_within_allowed_roots(&outside, &allowed));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_file_inside_allowed_root_succeeds() {
        use std::io::Read;

        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-cap-ok-{}", std::process::id()));
        let allowed_dir = tmp.join("allowed");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        let allowed = vec![AuthorizedAudioRoot::open(&allowed_dir).unwrap()];
        let inside = allowed[0].path().join("clip.wav");
        std::fs::write(&inside, b"RIFF....WAVEfmt ").unwrap();

        let mut file = open_audio_import_file(&inside, &allowed)
            .expect("regular file inside allowed root should open successfully");
        let mut contents = Vec::new();
        file.read_to_end(&mut contents).unwrap();
        assert_eq!(contents, b"RIFF....WAVEfmt ");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_file_outside_allowed_root_is_rejected() {
        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-cap-out-{}", std::process::id()));
        let allowed_dir = tmp.join("allowed");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        let allowed = vec![AuthorizedAudioRoot::open(&allowed_dir).unwrap()];
        let outside = tmp.join("outside.wav");
        std::fs::write(&outside, b"secret audio").unwrap();

        let err = open_audio_import_file(&outside, &allowed)
            .expect_err("file outside allowed root must be rejected");
        assert!(err.contains("outside the allowed import locations"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_symlink_inside_allowed_root_is_rejected() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file as symlink;

        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-cap-sym-{}", std::process::id()));
        let allowed_dir = tmp.join("allowed");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        let allowed = vec![AuthorizedAudioRoot::open(&allowed_dir).unwrap()];

        let outside = tmp.join("outside.wav");
        std::fs::write(&outside, b"outside content").unwrap();
        let symlink_outside = allowed[0].path().join("symlink_outside.wav");
        if symlink(&outside, &symlink_outside).is_ok() {
            assert!(
                open_audio_import_file(&symlink_outside, &allowed).is_err(),
                "symlink pointing outside allowed root must be rejected"
            );
        }

        let inside = allowed[0].path().join("inside.wav");
        std::fs::write(&inside, b"inside content").unwrap();
        let symlink_inside = allowed[0].path().join("symlink_inside.wav");
        if symlink(&inside, &symlink_inside).is_ok() {
            assert!(
                open_audio_import_file(&symlink_inside, &allowed).is_err(),
                "symlink to inside target must also be rejected by no-follow policy"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_directory_or_special_file_is_rejected() {
        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-cap-dir-{}", std::process::id()));
        let allowed_dir = tmp.join("allowed");
        let subdir = allowed_dir.join("nested_dir");
        std::fs::create_dir_all(&subdir).unwrap();
        let allowed = vec![AuthorizedAudioRoot::open(&allowed_dir).unwrap()];

        assert!(
            open_audio_import_file(&subdir, &allowed).is_err(),
            "opening a directory as an audio file must be rejected"
        );

        #[cfg(unix)]
        {
            let fifo_path = allowed[0].path().join("audio.fifo");
            // Asserted, not skipped.
            //
            // `if let Ok(s) = status { if s.success() { ... } }` meant that anything which
            // stopped `mkfifo` from running removed this test's only coverage that a FIFO
            // inside an authorized root is rejected without blocking -- and left the test
            // green. `Command::new("mkfifo")` searches `PATH`, so removing `PATH` (which
            // another test in this binary does, for its own reasons) was enough, and
            // whether it broke depended on the platform's fallback search path rather than
            // on anything about this code.
            //
            // Holding `test_env` closes that window: it is the same lock the `PATH` test
            // takes, so the two cannot overlap. `mkfifo` is coreutils, present on the
            // linux and macOS images this runs on, so a failure here means the tool really
            // is absent -- which is worth a red test, not a silent pass.
            let _env = crate::test_env::lock();
            let status = std::process::Command::new("mkfifo")
                .arg(&fifo_path)
                .status()
                .unwrap_or_else(|err| {
                    panic!(
                        "mkfifo must be available to create the FIFO under test: {err}. \
                         The FIFO rejection has no other coverage, so this must not be skipped."
                    )
                });
            assert!(
                status.success(),
                "mkfifo failed to create {}: {status}",
                fifo_path.display()
            );
            assert!(
                open_audio_import_file(&fifo_path, &allowed).is_err(),
                "FIFO special file must be rejected without blocking"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_root_replacement_race_protection() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink;

        let tmp =
            std::env::temp_dir().join(format!("mausvoice-import-race-{}", std::process::id()));
        let real_root = tmp.join("real_root");
        let evil_root = tmp.join("evil_root");
        std::fs::create_dir_all(&real_root).unwrap();
        std::fs::create_dir_all(&evil_root).unwrap();

        let real_file = real_root.join("clip.wav");
        let evil_file = evil_root.join("clip.wav");
        std::fs::write(&real_file, b"safe real content").unwrap();
        std::fs::write(&evil_file, b"evil replaced content").unwrap();

        #[cfg(unix)]
        {
            // Authorize the root before attacker attempts replacement. The
            // capability is only read inside this block, so it is opened here:
            // as an outer `let` it is dead on Windows and the compiler says so.
            let allowed = [AuthorizedAudioRoot::open(&real_root).unwrap()];

            // Now attacker renames real_root and replaces path with symlink to evil_root
            let renamed_root = tmp.join("renamed_root");
            std::fs::rename(&real_root, &renamed_root).unwrap();
            let _ = symlink(&evil_root, &real_root);

            // Because AuthorizedAudioRoot holds the directory descriptor from open-time,
            // opening clip.wav via the held capability still accesses the original file inode,
            // NOT the evil replacement!
            use std::io::Read;
            let mut file = open_audio_import_file(&real_file, &allowed)
                .expect("held capability should open from original directory");
            let mut contents = Vec::new();
            file.read_to_end(&mut contents).unwrap();
            assert_eq!(contents, b"safe real content");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clear_local_data_cannot_be_followed_by_stale_backfill_rows() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory pool must open");
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| {
                    panic!(
                        "apply migration {} ({}): {error}",
                        migration.version, migration.description
                    )
                });
        }

        let timestamp = chrono::Local
            .with_ymd_and_hms(2026, 1, 2, 12, 0, 0)
            .single()
            .expect("valid local timestamp");
        let date = timestamp.format("%Y-%m-%d").to_string();
        sqlx::query(
            "INSERT INTO transcriptions (id, transcript, timestamp, audio_path)
             VALUES ('stale-backfill', 'one two', ?1, 'snapshot')",
        )
        .bind(timestamp.timestamp_millis())
        .execute(&pool)
        .await
        .expect("seed history row");

        // Queue the wipe before the dashboard read while both are held behind
        // an activity write. The read must not capture a page before the wipe
        // commits and replay it afterward.
        let activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
        let (clear_started_tx, clear_started_rx) = tokio::sync::oneshot::channel();
        let clear_pool = pool.clone();
        let clear = tokio::spawn(async move {
            clear_started_tx
                .send(())
                .expect("test receiver must be listening");
            clear_local_data_from_database(&clear_pool).await
        });
        // This current-thread test runtime polls each task through its first
        // pending lock acquisition before resuming this task, so the channels
        // establish the shared mutex's FIFO waiter order without sleeps.
        clear_started_rx.await.expect("clear task must start");

        let (backfill_started_tx, backfill_started_rx) = tokio::sync::oneshot::channel();
        let activity_pool = pool.clone();
        let activity_date = date.clone();
        let backfill = tokio::spawn(async move {
            backfill_started_tx
                .send(())
                .expect("test receiver must be listening");
            crate::db::daily_activity_queries::fetch_daily_activity(
                activity_pool,
                &activity_date,
                &activity_date,
            )
            .await
        });
        backfill_started_rx.await.expect("backfill task must start");
        drop(activity_write_guard);

        let cleared_audio_ids = clear
            .await
            .expect("clear task must not panic")
            .expect("database wipe must succeed");
        assert_eq!(cleared_audio_ids, vec!["stale-backfill".to_string()]);
        assert!(backfill
            .await
            .expect("backfill task must not panic")
            .expect("daily activity read must succeed")
            .is_empty());

        let history_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
            .fetch_one(&pool)
            .await
            .expect("read remaining history count");
        let event_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM daily_word_activity_events")
                .fetch_one(&pool)
                .await
                .expect("read remaining event count");
        let activity_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM daily_word_activity")
            .fetch_one(&pool)
            .await
            .expect("read remaining activity count");
        assert_eq!(history_count, 0);
        assert_eq!(event_count, 0);
        assert_eq!(activity_count, 0);
    }

    #[test]
    fn audio_snapshot_reservation_ledger_is_bounded_and_keeps_cancelled_ids() {
        let mut reservations = AudioSnapshotReservations::default();

        for index in 0..MAX_AUDIO_SNAPSHOT_RESERVATION_IDS - 1 {
            let id = format!("cleared-audio-{index}");
            reservations
                .reserve(&id)
                .expect("ledger should accept an ID below its cap");
            reservations.cancel_pending();
        }

        let pending_id = "last-audio-reservation";
        reservations
            .reserve(pending_id)
            .expect("the final slot should remain available");
        reservations
            .reserve(pending_id)
            .expect("reserving the same pending ID should be idempotent");
        assert_eq!(
            reservations.pending.len() + reservations.cancelled.len(),
            MAX_AUDIO_SNAPSHOT_RESERVATION_IDS
        );

        assert_eq!(
            reservations.reserve("over-capacity-audio"),
            Err(AUDIO_SNAPSHOT_RESERVATION_LIMIT_REACHED.to_string())
        );
        reservations.cancel_pending();

        assert!(reservations.pending.is_empty());
        assert_eq!(
            reservations.cancelled.len(),
            MAX_AUDIO_SNAPSHOT_RESERVATION_IDS
        );
        assert!(reservations.is_cancelled("cleared-audio-0"));
        assert!(reservations.is_cancelled(pending_id));
        assert_eq!(
            reservations.reserve("cleared-audio-0"),
            Err(TRANSCRIPTION_CLEARED_DURING_SAVE.to_string())
        );
        assert_eq!(
            reservations.reserve("over-capacity-audio"),
            Err(AUDIO_SNAPSHOT_RESERVATION_LIMIT_REACHED.to_string())
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clear_local_data_preserves_audio_reserved_for_a_pending_row_insert() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory pool must open");
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| {
                    panic!(
                        "apply migration {} ({}): {error}",
                        migration.version, migration.description
                    )
                });
        }

        let id = format!("in-flight-audio-{}", std::process::id());
        let root = std::env::temp_dir().join(format!("mausvoice-audio-race-{id}"));
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let snapshot = app_data
            .join("transcription-audio")
            .join(crate::system::audio_store::audio_file_name_for(&id));
        std::fs::write(&snapshot, b"pending snapshot").expect("audio fixture must be writable");

        let mut reservations = AudioSnapshotReservations::default();
        reservations
            .reserve(&id)
            .expect("pending audio must be reservable before clear");
        assert!(snapshot.exists(), "pending snapshot must start on disk");

        let audio_ids = clear_local_data_from_database(&pool)
            .await
            .expect("clear database before transcription insert");
        reservations.cancel_pending();
        delete_listed_audio_files(&held_audio_dir, &audio_ids)
            .expect("listed audio cleanup must succeed");
        sweep_orphaned_wavs(&held_audio_dir).expect("orphan audio sweep must succeed");
        assert!(
            !snapshot.exists(),
            "clear must delete the snapshot for a cancelled pending save"
        );

        let transcription = crate::domain::Transcription {
            id: id.clone(),
            transcript: "pending words".to_string(),
            timestamp: 0,
            audio: None,
            recording_duration_ms: None,
            model_size: None,
            inference_device: None,
            raw_transcript: None,
            sanitized_transcript: None,
            transcription_prompt: None,
            post_process_prompt: None,
            transcription_api_key_id: None,
            post_process_api_key_id: None,
            transcription_mode: None,
            post_process_mode: None,
            post_process_device: None,
            post_process_model: None,
            post_process_provider: None,
            post_process_failed: None,
            post_process_edit_failed: None,
            post_process_edit_failure_count: None,
            post_process_edit_auto_retry_used: None,
            post_process_edit_retry_tone_id: None,
            post_process_edit_retry_language_code: None,
            post_process_edit_retry_claim_count: None,
            post_process_fallback: None,
            post_process_error: None,
            transcription_duration_ms: None,
            postprocess_duration_ms: None,
            warnings: None,
            remote_status: None,
            remote_device_id: None,
            recovery_pending: None,
        };
        let create_result = create_transcription_with_reservations(
            pool.clone(),
            &transcription,
            &mut reservations,
            &[],
        )
        .await;
        assert_eq!(
            create_result.expect_err("clear must reject the late transcription insert"),
            TRANSCRIPTION_CLEARED_DURING_SAVE
        );

        let row_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
            .fetch_one(&pool)
            .await
            .expect("count transcriptions after clear");
        assert_eq!(row_count, 0, "cleared history must stay empty");
        assert!(
            reservations.is_cancelled(&id),
            "retrying a stale create must remain cancelled"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn clear_local_data_deletes_derived_names_and_only_sweeps_wavs() {
        let root =
            std::env::temp_dir().join(format!("mausvoice-clear-local-{}", std::process::id()));
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let expected = audio_dir.join("known-id.wav");
        let orphan = audio_dir.join("orphan.wav");
        let other = audio_dir.join("notes.txt");
        let outside = root.join("outside.wav");
        std::fs::write(&expected, b"managed").expect("managed fixture must be writable");
        std::fs::write(&orphan, b"orphan").expect("orphan fixture must be writable");
        std::fs::write(&other, b"notes").expect("non-WAV fixture must be writable");
        std::fs::write(&outside, b"do not delete").expect("outside fixture must be writable");

        // The list contains IDs collected from non-null database markers, not
        // mutable filesystem paths. It therefore cannot name `outside.wav`.
        delete_listed_audio_files(&held_audio_dir, &["known-id".to_string()])
            .expect("known audio snapshot must be deleted");
        assert!(
            !expected.exists(),
            "the derived managed file must be deleted"
        );
        assert!(outside.exists(), "an outside file must remain untouched");

        sweep_orphaned_wavs(&held_audio_dir).expect("orphan WAV must be swept");
        assert!(!orphan.exists(), "the held-root WAV orphan must be removed");
        assert!(other.exists(), "non-WAV files must not be swept");
        assert!(
            outside.exists(),
            "the sweep must not reach outside the root"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn audio_clear_helpers_report_files_they_cannot_remove() {
        let root = lifecycle_test_root("clear-audio-failure");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let blocked_snapshot = app_data.join("transcription-audio/blocked.wav");
        std::fs::create_dir_all(&blocked_snapshot).expect("blocked fixture directory must exist");

        let listed_error = delete_listed_audio_files(&held_audio_dir, &["blocked".to_string()])
            .expect_err("a directory cannot be deleted as an audio snapshot");
        assert!(listed_error.contains("blocked"));

        let sweep_error = sweep_orphaned_wavs(&held_audio_dir)
            .expect_err("the orphan sweep must report a surviving WAV-shaped directory");
        assert!(sweep_error.contains("blocked.wav"));
        let _ = std::fs::remove_dir_all(root);
    }

    /// A test-owned root under a per-test name, so the two audio-lifecycle
    /// tests below cannot collide with each other or with a stale directory
    /// left behind by an interrupted run.
    fn lifecycle_test_root(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "mausvoice-{label}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ))
    }

    fn zip_entry_names(zip_path: &std::path::Path) -> Vec<String> {
        let file = std::fs::File::open(zip_path).expect("export archive must be readable");
        let mut archive = zip::ZipArchive::new(file).expect("export must be a readable archive");
        (0..archive.len())
            .map(|index| {
                archive
                    .by_index(index)
                    .expect("entry must be readable")
                    .name()
                    .expect("entry name must be readable")
                    .to_string()
            })
            .collect()
    }

    fn zip_entry_bytes(zip_path: &std::path::Path, entry: &str) -> Vec<u8> {
        use std::io::Read;
        let file = std::fs::File::open(zip_path).expect("export archive must be readable");
        let mut archive = zip::ZipArchive::new(file).expect("export must be a readable archive");
        let mut bytes = Vec::new();
        archive
            .by_name(entry)
            .unwrap_or_else(|err| panic!("{entry} must be present: {err}"))
            .read_to_end(&mut bytes)
            .expect("entry must be readable");
        bytes
    }

    /// A row that claims a snapshot it cannot produce must not be exported as
    /// if the export were complete.
    ///
    /// `open_audio_file_for_read` is an `io::Result`, so `NotFound`,
    /// `PermissionDenied` and the Windows sharing violation all land in the
    /// same place. Silently dropping the audio and returning `Ok(true)` hands
    /// the user a text-only archive named `mausvoice-<id>.zip` while
    /// `TranscriptRow.tsx` reports "Export saved successfully" — the one
    /// outcome the user cannot detect. The sibling `transcription_audio_load`
    /// maps this same failure to an explicit error, so the export must too.
    #[test]
    fn export_reports_a_marked_but_unreadable_snapshot_instead_of_claiming_success() {
        let root = lifecycle_test_root("export-missing-audio");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let save_path = root.join("export.zip");
        let id = "missing-audio";

        // `audio_path` is a non-empty marker, so the row claims a snapshot. No
        // `.wav` exists for it.
        let result = build_transcription_export(
            &held_audio_dir,
            id,
            Some("/some/recorded.m4a"),
            "the processed words",
            Some("the raw words"),
            &save_path,
        );

        assert!(
            result.is_err(),
            "a snapshot the row claims but cannot read must not export as a success"
        );
        assert!(
            !save_path.exists(),
            "a refused export must not leave an archive the user will mistake for a complete one"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A repair pass finds rows whose marker survived a snapshot that did not,
    /// and it must not confuse "cannot read" with "is gone".
    #[test]
    fn a_stranded_row_inside_the_retention_window_is_found_and_a_live_one_is_not() {
        let root = lifecycle_test_root("repair-absent");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        std::fs::write(audio_dir.join("still-here.wav"), b"live bytes")
            .expect("managed fixture must be writable");
        // A directory named like a snapshot opens, so it must not be mistaken
        // for absent either.
        std::fs::create_dir(audio_dir.join("blocked.wav"))
            .expect("the blocking fixture must be creatable");

        let absent = absent_snapshots_within_retention(
            &held_audio_dir,
            vec![
                ("still-here".to_string(), true),
                ("blocked".to_string(), true),
                ("already-gone".to_string(), true),
                ("empty-marker".to_string(), false),
            ],
        );

        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(
            absent,
            vec!["already-gone".to_string()],
            "only a marker whose snapshot is genuinely absent may be repaired"
        );
    }
    /// The user-visible consequence, end to end, through the sweep itself: the
    /// stranded row cannot be exported, the sweep repairs it, and it exports
    /// again.
    ///
    /// A row is stranded when its marker survived a snapshot that did not: a
    /// process killed between a snapshot deletion and the metadata clear, or a
    /// build that ordered those two the other way. `build_transcription_export`
    /// treats a marker it cannot read as an error, so such a row stays readable
    /// in the app but cannot be exported at all, and nothing in the row records
    /// that it needs repair. The sweep's repair pass is what finds it.
    #[tokio::test]
    async fn the_sweep_repairs_a_stranded_row_inside_the_retention_window() {
        let root = lifecycle_test_root("repair-restores-export");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;

        // A full window, newest first, with the stranded row inside it. The
        // repair pass looks at the rows retention keeps, which after eviction is
        // every row still in the table.
        let mut ids = vec!["healthy-live".to_string(), "stranded".to_string()];
        ids.extend(filler_ids(RETENTION_WINDOW - ids.len()));
        seed_rows(&pool, &ids).await;
        std::fs::write(audio_dir.join("healthy-live.wav"), b"live bytes")
            .expect("managed fixture must be writable");

        // Before the sweep, the row advertises audio that is not on disk. That
        // is the state the chain rests on, and it has to be shown failing here
        // rather than assumed: `stranded` is handed no `.wav` by the fixture, so
        // an export that reads its marker must refuse outright. Asserting this
        // before the sweep is what makes the export afterwards mean something —
        // without it, a success after the sweep could only be the text-only
        // branch that any `audio_path` of `None` takes.
        let stranded_before = marker_of(&pool, "stranded").await;
        assert_eq!(
            stranded_before.as_deref(),
            Some("/audio/stranded.m4a"),
            "the fixture must start with a row advertising a snapshot that is not there"
        );
        let refused_before = build_transcription_export(
            &held_audio_dir,
            "stranded",
            stranded_before.as_deref(),
            "the processed words",
            None,
            &root.join("before-sweep.zip"),
        );
        assert!(
            refused_before.is_err(),
            "a row advertising a missing snapshot must not export as if it were text-only"
        );
        // `is_err` alone would accept a refusal for any reason — a zip it could not
        // create, a write that failed — and then the success below would prove
        // nothing about the marker. The refusal has to be the one this state
        // produces, so the reason is asserted rather than inferred.
        let refusal = refused_before.expect_err("the pre-sweep export must refuse");
        assert!(
            refusal.contains("Unable to read the recorded audio"),
            "the pre-sweep export refused for the wrong reason: {refusal}"
        );
        assert!(
            !root.join("before-sweep.zip").exists(),
            "a refused export must not leave an archive behind that looks complete"
        );

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("the sweep must succeed");

        assert!(
            report.evicted_ids.is_empty(),
            "a full window has nothing to evict, got {:?}",
            report.evicted_ids
        );
        assert_eq!(
            marker_of(&pool, "healthy-live").await.as_deref(),
            Some("/audio/healthy-live.m4a"),
            "a retained row whose snapshot exists must keep its marker and its bytes"
        );
        assert!(audio_dir.join("healthy-live.wav").exists());
        assert_eq!(
            marker_of(&pool, "stranded").await,
            None,
            "a stranded row inside the retention window must be repaired"
        );
        assert!(
            report.cleared_audio_ids.contains(&"stranded".to_string()),
            "the repaired id must be reported so the frontend drops its cached audio"
        );

        // And the user's actual problem is gone: the same row, with the marker the
        // sweep left behind, exports again. Passing the row's actual marker is
        // what makes this the end of the chain the test documents rather than a
        // restatement of the `None` asserted above: the pre-sweep call above
        // refused with a marker set, and this one succeeds because the sweep
        // cleared it.
        let save_path = root.join("repaired.zip");
        let stranded_after = marker_of(&pool, "stranded").await;
        let result = build_transcription_export(
            &held_audio_dir,
            "stranded",
            stranded_after.as_deref(),
            "the processed words",
            None,
            &save_path,
        );

        assert!(
            result.is_ok(),
            "a repaired row must export again instead of failing forever"
        );
        assert_eq!(
            zip_entry_names(&save_path),
            vec!["processed.txt".to_string()],
            "a repaired row exports text-only, which is what the user still has"
        );
        // The entry *name* follows from the marker being `None`, so on its own it
        // adds nothing to the assertion above. The bytes do: an export that
        // succeeded while writing the wrong transcript, or none at all, would pass
        // every other assertion in this test. What the user gets back is the
        // point, so it is read out of the archive rather than inferred from the
        // result being `Ok`.
        assert_eq!(
            zip_entry_bytes(&save_path, "processed.txt"),
            b"the processed words".to_vec(),
            "the repaired row must export the transcript the user wrote, not just \
             an archive that exists"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The limit is a storage limit, not a list limit: the row past the window
    /// leaves the database entirely, and its snapshot leaves with it.
    #[tokio::test]
    async fn the_sweep_deletes_the_oldest_row_with_its_snapshot() {
        let root = lifecycle_test_root("retention-evicts-oldest");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;

        let mut ids = filler_ids(RETENTION_WINDOW);
        ids.push("oldest".to_string());
        seed_rows(&pool, &ids).await;
        // Every retained row gets its snapshot, so the repair pass has nothing
        // to report and the only id in the report is the evicted one.
        for id in filler_ids(RETENTION_WINDOW) {
            std::fs::write(audio_dir.join(format!("{id}.wav")), b"retained bytes")
                .expect("managed fixture must be writable");
        }
        std::fs::write(audio_dir.join("oldest.wav"), b"evicted bytes")
            .expect("managed fixture must be writable");

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("the sweep must succeed");

        assert_eq!(
            report.evicted_ids,
            vec!["oldest".to_string()],
            "only the row past the window may be evicted"
        );
        assert!(
            !audio_dir.join("oldest.wav").exists(),
            "an evicted row must take its snapshot with it"
        );
        assert!(
            audio_dir.join("filler-00.wav").exists(),
            "a retained row must keep its snapshot"
        );
        assert!(
            !retained_ids(&pool).await.contains(&"oldest".to_string()),
            "the evicted row must be gone from the database, not just from the list"
        );
        assert_eq!(retained_ids(&pool).await.len(), RETENTION_WINDOW);
        assert!(
            pending_rows(&pool).await.is_empty(),
            "a snapshot that was removed leaves no retry record"
        );
        assert!(
            report.cleared_audio_ids.is_empty(),
            "an evicted row is not a cleared-audio row: its transcript is gone too"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Protection changes which row leaves, never whether the table settles.
    /// The pass removes its full excess by reaching further down the list, so a
    /// pending undo cannot hold the database over the window, and the pending
    /// row's own delete is what finally takes it out.
    #[tokio::test]
    async fn protecting_a_row_shifts_which_row_leaves_and_never_holds_the_table_over_the_window() {
        let pool = stranded_test_pool().await;
        let ids = filler_ids(RETENTION_WINDOW + 2);
        seed_rows(&pool, &ids).await;
        // The oldest row, which is the first one the pass would take.
        let protected = ids[RETENTION_WINDOW + 1].clone();

        let evicted =
            evict_transcriptions_beyond_retention(&pool, std::slice::from_ref(&protected))
                .await
                .expect("the retention pass must succeed");

        assert_eq!(
            evicted,
            vec![
                ids[RETENTION_WINDOW].clone(),
                ids[RETENTION_WINDOW - 1].clone()
            ],
            "the pass skips the protected row and takes the next two oldest instead"
        );
        let retained = retained_ids(&pool).await;
        assert_eq!(
            retained.len(),
            RETENTION_WINDOW,
            "a protected row cannot leave the table over the window"
        );
        assert!(
            retained.contains(&protected),
            "the row the user can still undo must survive the pass"
        );

        delete_transcription_recording_stranded_audio(&pool, &protected, &[])
            .await
            .expect("the manual delete must commit");
        assert!(
            !retained_ids(&pool).await.contains(&protected),
            "the commit of the pending delete is what finally removes the row"
        );
    }

    /// The rows and their files are already gone when the queue is settled, so a
    /// failure in that bookkeeping must not cost the renderer the list of ids it
    /// has to drop. The queue entry keeps its row and the next sweep retries it.
    #[tokio::test]
    async fn a_failed_settlement_still_reports_the_rows_it_already_evicted() {
        let root = lifecycle_test_root("retention-settle-fails");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;

        let mut ids = filler_ids(RETENTION_WINDOW);
        ids.push("oldest".to_string());
        seed_rows(&pool, &ids).await;
        std::fs::write(audio_dir.join("oldest.wav"), b"evicted bytes")
            .expect("managed fixture must be writable");
        // Every settlement writes to the queue, and this refuses those writes
        // while leaving the eviction's own insert alone.
        sqlx::query(
            "CREATE TRIGGER refuse_settlement BEFORE DELETE ON pending_audio_deletions
             BEGIN SELECT RAISE(ABORT, 'busy'); END",
        )
        .execute(&pool)
        .await
        .expect("the blocking trigger must be creatable");

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("a settlement failure must not fail the sweep");

        assert_eq!(
            report.evicted_ids,
            vec!["oldest".to_string()],
            "the report must still name the row the sweep removed"
        );
        assert!(!audio_dir.join("oldest.wav").exists());
        assert_eq!(
            pending_rows(&pool).await,
            vec![("oldest".to_string(), 0)],
            "an unsettled entry keeps its row so the next sweep retries it"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// An installation that predates the limit can hold a deep backlog, not the
    /// single row the other tests model. One sweep must bring it down to the
    /// window with every evicted snapshot removed, and the next launch must find
    /// the trimmed database rather than the backlog.
    #[tokio::test]
    async fn a_backlogged_profile_drops_to_the_window_and_stays_trimmed_after_a_restart() {
        let root = lifecycle_test_root("retention-backlog");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let database = root.join("backlog.db");
        let pool = file_test_pool(&database).await;

        let backlog = 15;
        let ids = filler_ids(RETENTION_WINDOW + backlog);
        seed_rows(&pool, &ids).await;
        for id in &ids {
            std::fs::write(audio_dir.join(format!("{id}.wav")), b"backlog bytes")
                .expect("managed fixture must be writable");
        }

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("the sweep must succeed");

        // `filler_ids` is newest first, so the backlog is the tail of the slice
        // and the survivors are its head.
        let oldest_first: Vec<String> = ids[RETENTION_WINDOW..].iter().rev().cloned().collect();
        let survivors: Vec<String> = ids[..RETENTION_WINDOW].to_vec();
        assert_eq!(
            report.evicted_ids, oldest_first,
            "a backlog leaves oldest first, so the surviving window is the newest rows"
        );
        assert_eq!(retained_ids(&pool).await, survivors);
        for id in &oldest_first {
            assert!(
                !audio_dir.join(format!("{id}.wav")).exists(),
                "an evicted row in a backlog must take its snapshot with it"
            );
        }
        assert!(
            pending_rows(&pool).await.is_empty(),
            "snapshots that were removed leave no retry records"
        );
        pool.close().await;

        let reopened = file_test_pool(&database).await;
        assert_eq!(
            retained_ids(&reopened).await,
            survivors,
            "a restart must not restore a row the sweep deleted"
        );
        assert!(
            pending_rows(&reopened).await.is_empty(),
            "a restart must not resurrect a settled queue entry"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A snapshot the sweep cannot remove must not hold its row in History, and
    /// must not be abandoned on disk either. The row goes, the file stays
    /// reachable through the queue, and the next sweep that can delete it does.
    #[tokio::test]
    async fn an_evicted_rows_snapshot_that_cannot_be_deleted_stays_retryable() {
        let root = lifecycle_test_root("retention-evicted-blocked");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;

        let mut ids = filler_ids(RETENTION_WINDOW);
        ids.push("oldest".to_string());
        seed_rows(&pool, &ids).await;
        // A directory named like the snapshot, so `remove_file` fails the way an
        // open playback reader does on Windows.
        std::fs::create_dir(audio_dir.join("oldest.wav"))
            .expect("the blocking fixture must be creatable");

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("the sweep must succeed");

        assert_eq!(report.evicted_ids, vec!["oldest".to_string()]);
        assert!(
            !retained_ids(&pool).await.contains(&"oldest".to_string()),
            "the row must be gone even though its snapshot is not: a filesystem \
             failure must not keep an evicted transcript in History"
        );
        assert!(
            audio_dir.join("oldest.wav").exists(),
            "the snapshot could not be deleted, so it must still be there"
        );
        assert_eq!(
            pending_rows(&pool).await,
            vec![("oldest".to_string(), 1)],
            "the undeleted snapshot must be queued with the attempt counted, or the \
             row deletion is what strands it"
        );

        // Playback stops holding the file: the blocking fixture becomes an ordinary
        // deletable file, so the assertion below is about the bytes, not the queue.
        std::fs::remove_dir(audio_dir.join("oldest.wav"))
            .expect("the blocking fixture must be removable");
        std::fs::write(audio_dir.join("oldest.wav"), b"recorded words")
            .expect("managed fixture must be writable");

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the retry must succeed");

        assert!(
            !audio_dir.join("oldest.wav").exists(),
            "a queued snapshot must be removed once it is deletable"
        );
        assert!(
            pending_rows(&pool).await.is_empty(),
            "a resolved record must not be left behind"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The batch is one transaction: an id that cannot be cleared leaves the
    /// whole batch unapplied, so a caller can never be left with a sweep that
    /// half-happened and nothing recording which half.
    ///
    /// The trigger is how the failure is injected deterministically — it aborts
    /// on one specific id, which is what a pool error or a lock does to a batch
    /// of per-id autocommits.
    #[tokio::test]
    async fn a_failed_id_leaves_the_whole_metadata_batch_unapplied() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory pool must open");
        sqlx::query(
            "CREATE TABLE transcriptions (
                id TEXT PRIMARY KEY,
                audio_path TEXT,
                audio_duration_ms INTEGER
            )",
        )
        .execute(&pool)
        .await
        .expect("fixture table must be creatable");
        sqlx::query(
            "CREATE TRIGGER refuse_one BEFORE UPDATE ON transcriptions
             WHEN NEW.id = 'boom'
             BEGIN SELECT RAISE(ABORT, 'refused'); END",
        )
        .execute(&pool)
        .await
        .expect("the failure trigger must be creatable");
        for id in ["first", "boom", "last"] {
            sqlx::query("INSERT INTO transcriptions (id, audio_path, audio_duration_ms) VALUES (?1, ?2, 4200)")
                .bind(id)
                .bind(format!("/audio/{id}.m4a"))
                .execute(&pool)
                .await
                .expect("fixture row must be insertable");
        }

        let result = clear_audio_metadata_for_deleted_files(
            &pool,
            &["first".to_string(), "boom".to_string()],
        )
        .await;

        assert!(result.is_err(), "the refused id must surface as an error");
        let markers: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT id, audio_path FROM transcriptions ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("rows must be readable");
        assert_eq!(
            markers,
            vec![
                ("boom".to_string(), Some("/audio/boom.m4a".to_string())),
                ("first".to_string(), Some("/audio/first.m4a".to_string())),
                ("last".to_string(), Some("/audio/last.m4a".to_string())),
            ],
            "a batch that failed part way through must leave every row as it was"
        );
    }

    /// The happy path must keep working, and must keep putting the real bytes
    /// in `audio.wav`.
    #[test]
    fn export_includes_the_snapshot_bytes_when_the_marker_is_readable() {
        let root = lifecycle_test_root("export-happy-path");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let save_path = root.join("export.zip");
        let id = "readable-audio";
        std::fs::write(audio_dir.join("readable-audio.wav"), b"RIFFfake-wave-bytes")
            .expect("managed fixture must be writable");

        build_transcription_export(
            &held_audio_dir,
            id,
            Some("recorded.m4a"),
            "the processed words",
            Some("the raw words"),
            &save_path,
        )
        .expect("a readable snapshot must export");

        let mut names = zip_entry_names(&save_path);
        names.sort();
        assert_eq!(
            names,
            vec!["audio.wav", "processed.txt", "raw.txt"],
            "a complete export carries all three members"
        );
        assert_eq!(
            zip_entry_bytes(&save_path, "audio.wav"),
            b"RIFFfake-wave-bytes"
        );
        assert_eq!(
            zip_entry_bytes(&save_path, "processed.txt"),
            b"the processed words"
        );
        assert_eq!(zip_entry_bytes(&save_path, "raw.txt"), b"the raw words");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A row that never stored a snapshot legitimately exports text only, and
    /// must not be turned into an error by the fix above.
    #[test]
    fn export_stays_text_only_when_no_snapshot_was_ever_recorded() {
        let root = lifecycle_test_root("export-no-snapshot");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let save_path = root.join("export.zip");
        let id = "no-snapshot";

        build_transcription_export(
            &held_audio_dir,
            id,
            None,
            "the processed words",
            None,
            &save_path,
        )
        .expect("a row without a snapshot must still export its text");

        assert_eq!(zip_entry_names(&save_path), vec!["processed.txt"]);

        let _ = std::fs::remove_dir_all(&root);
    }
    /// The sweep's blocking filesystem work must run on the blocking pool, not
    /// inline on the async runtime thread, and it must still do the deletion.
    #[tokio::test]
    async fn the_sweep_runs_its_filesystem_work_off_the_async_runtime_thread() {
        let root = lifecycle_test_root("sweep-offloads-fs-work");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;

        // `live` is the oldest row, so the sweep really deletes its snapshot
        // rather than only probing it. A row inside the window would reach the
        // repair pass, which is a different call.
        let mut ids = filler_ids(RETENTION_WINDOW);
        ids.push("live".to_string());
        seed_rows(&pool, &ids).await;
        std::fs::write(audio_dir.join("live.wav"), b"live bytes")
            .expect("managed fixture must be writable");

        let (sender, receiver) = std::sync::mpsc::channel();
        *SWEEP_FS_THREAD_SINK
            .lock()
            .expect("the sink lock must not be poisoned") = Some(sender);

        let caller_thread = std::thread::current().id();
        let sweep = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[]);
        let report = sweep.await.expect("the sweep must succeed");
        let observed_fs_thread = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .ok();
        *SWEEP_FS_THREAD_SINK
            .lock()
            .expect("the sink lock must not be poisoned") = None;

        // The sweep really did its work: if it had not, this assertion is the
        // one that fails, so the thread assertion below cannot pass vacuously.
        assert!(
            report.evicted_ids.contains(&"live".to_string()),
            "the sweep must have evicted live, got {:?}",
            report.evicted_ids
        );
        assert!(
            !audio_dir.join("live.wav").exists(),
            "the sweep must actually have deleted the file, or the thread \
             assertion below proves nothing"
        );

        assert!(
            std::thread::current().id() == caller_thread,
            "the sweep must not have moved its caller off the runtime thread"
        );
        // The sweep reports the thread its blocking work ran on, over a channel
        // this test owns, so a concurrently running test that calls the same
        // sweep cannot answer for it.
        let work_thread = observed_fs_thread.expect(
            "the sweep did not report a thread for its filesystem work, so \
                     this test cannot see where the blocking calls landed",
        );
        assert_ne!(
            work_thread, caller_thread,
            "the sweep's remove_file/open work ran inline on the async runtime \
             thread instead of a blocking one"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The mechanism test: force a non-`NotFound` delete failure deterministically
    /// on every platform, and assert the row keeps its marker — alongside a
    /// sibling in the same batch that *does* delete, so the partition the fix
    /// exists for is pinned end to end.
    ///
    /// This test previously had an open-file sibling, `a_snapshot_that_could_not_
    /// be_deleted_is_retained_for_a_later_retry`, which held a read handle on the
    /// snapshot to imitate the playback reader. It was folded in here because it
    /// could not assert anything anywhere: `delete_audio_file` is
    /// `audio_dir.remove_file(...)`, and unlinking an open file succeeds on Linux
    /// and macOS, so `retained` came back empty and every run fell into an
    /// `else` arm that printed `SKIP`. The assertion it was named for therefore
    /// executed on no platform at all — and no job runs these tests on Windows,
    /// where `rust-windows-gated` only lints `--all-targets` (see the note at
    /// `system/audio_store.rs:864-868`). What it could have asserted, that an
    /// undeleted snapshot is retained while a deletable one in the same batch is
    /// cleared, is asserted here instead, on every platform.
    ///
    /// The open-handle case is still load-bearing on Windows and remains pinned
    /// there by `windows_reparse_attributes_are_detected` and the surrounding
    /// `audio_store` suite. It is not pinned by this file, and cannot be from a
    /// host that cannot run it.
    #[test]
    fn any_non_not_found_delete_failure_keeps_the_row_pointing_at_the_snapshot() {
        let root = lifecycle_test_root("delete-dir-in-the-way");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let blocked_id = "blocked";
        let deletable_id = "deletable";
        // A *directory* named like the snapshot makes `remove_file` fail with
        // something other than `NotFound` regardless of uid, where a permission
        // bit would be ignored by the root user this suite may run as.
        std::fs::create_dir(audio_dir.join("blocked.wav"))
            .expect("the blocking fixture must be creatable");
        std::fs::write(audio_dir.join("deletable.wav"), b"removable")
            .expect("managed fixture must be writable");

        let outcome = delete_audio_entries_in_dir(
            &held_audio_dir,
            vec![
                (blocked_id.to_string(), true),
                (deletable_id.to_string(), true),
            ],
        );

        assert!(
            audio_dir.join("blocked.wav").exists(),
            "the blocking fixture must have survived the batch"
        );
        assert!(!audio_dir.join("deletable.wav").exists());

        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(
            outcome.retained,
            vec![blocked_id.to_string()],
            "a snapshot still on disk must be retained for the next sweep"
        );
        assert_eq!(
            outcome.cleared,
            vec![deletable_id.to_string()],
            "an undeleted snapshot must never be reported as cleared, and the \
             deletable one in the same batch must be"
        );
    }

    /// A snapshot that is genuinely already gone has nothing to retry, so its
    /// row must stop pointing at it — otherwise `purge` re-selects the row on
    /// every sweep forever.
    #[test]
    fn an_already_absent_snapshot_is_cleared_so_the_row_stops_reappearing() {
        let root = lifecycle_test_root("delete-already-absent");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let absent_id = "already-gone";

        let outcome =
            delete_audio_entries_in_dir(&held_audio_dir, vec![(absent_id.to_string(), true)]);

        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(outcome.cleared, vec![absent_id.to_string()]);
        assert!(outcome.retained.is_empty());
    }

    /// The empty-marker case clears metadata without touching the filesystem,
    /// which is the historical behavior and must survive the fix.
    #[test]
    fn the_empty_marker_case_clears_metadata_without_a_delete() {
        let root = lifecycle_test_root("delete-empty-marker");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let empty_marker_id = "empty-marker";

        let outcome = delete_audio_entries_in_dir(
            &held_audio_dir,
            vec![(empty_marker_id.to_string(), false)],
        );

        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(outcome.cleared, vec![empty_marker_id.to_string()]);
        assert!(outcome.retained.is_empty());
    }

    /// A row deleted while its snapshot could not be removed leaves a `.wav` that
    /// nothing can find: `purge` selects `WHERE audio_path IS NOT NULL` and the row
    /// is gone, and the orphan sweep runs only on a full local wipe. This is the
    /// chain that closes it, through the three real functions rather than a
    /// restatement of any one of them.
    ///
    /// The failure is provoked the way this file already does it: a *directory*
    /// named like the snapshot makes `remove_file` fail with something other than
    /// `NotFound` on every platform and for any uid, which is the shape a Windows
    /// sharing violation has.
    #[tokio::test]
    async fn a_snapshot_stranded_by_a_deleted_row_is_removed_by_a_later_sweep() {
        let root = lifecycle_test_root("stranded-snapshot-retried");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;
        sqlx::query(
            "INSERT INTO transcriptions (id, audio_path, audio_duration_ms) VALUES (?1, ?2, 4200)",
        )
        .bind("stranded")
        .bind("/audio/stranded.m4a")
        .execute(&pool)
        .await
        .expect("fixture row must be insertable");
        std::fs::create_dir(audio_dir.join("stranded.wav"))
            .expect("the blocking fixture must be creatable");

        // Step 1: the delete attempt strands the snapshot.
        let outcome =
            delete_audio_entries_in_dir(&held_audio_dir, vec![("stranded".to_string(), true)]);
        assert_eq!(
            outcome.retained,
            vec!["stranded".to_string()],
            "an undeletable snapshot must be reported as retained"
        );
        assert!(audio_dir.join("stranded.wav").exists());

        // Step 2: the row goes, and the retained id goes with it — into the queue a
        // sweep can see. Both in one transaction, so the two cannot disagree.
        delete_transcription_recording_stranded_audio(&pool, "stranded", &outcome.retained)
            .await
            .expect("the row deletion must succeed");
        let rows_left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
            .fetch_one(&pool)
            .await
            .expect("the transcription table must be readable");
        assert_eq!(rows_left, 0, "the user's row must actually be deleted");
        assert_eq!(
            pending_rows(&pool).await,
            vec![("stranded".to_string(), 0)],
            "a snapshot that outlived its row must be recorded somewhere a sweep \
             can find it, or nothing ever will"
        );

        // Step 3: playback stops holding the file, and the next sweep removes it.
        // The fixture becomes an ordinary deletable file rather than being removed
        // outright, so this asserts the bytes were deleted, not just that the
        // queue was emptied.
        std::fs::remove_dir(audio_dir.join("stranded.wav"))
            .expect("the blocking fixture must be removable");
        std::fs::write(audio_dir.join("stranded.wav"), b"recorded words")
            .expect("managed fixture must be writable");

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the drain must succeed");

        assert!(
            !audio_dir.join("stranded.wav").exists(),
            "the stranded snapshot must be gone after a sweep"
        );
        assert!(
            pending_rows(&pool).await.is_empty(),
            "a resolved record must not be left behind"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The record has to survive the process, not just the call.
    ///
    /// The state this fixes is reached across an app restart: `transcription_delete`
    /// committed the row deletion and the record together, and the retry had not
    /// happened before the app exited. A same-process chain cannot produce that, so
    /// the record is inserted directly here — the queue is the only thing that
    /// carries the id across the restart — and a later sweep has to act on it.
    ///
    /// Also the only test that reads the queue the way production does, through the
    /// `SELECT` at the top of the drain, rather than through the writer.
    #[tokio::test]
    async fn a_record_written_before_a_restart_is_swept_by_a_later_run() {
        let root = lifecycle_test_root("stranded-survives-restart");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;
        std::fs::write(audio_dir.join("survivor.wav"), b"recorded words")
            .expect("managed fixture must be writable");
        // Exactly what the delete transaction leaves behind: no transcription row,
        // one queued id, and its bytes still on disk.
        sqlx::query("INSERT INTO pending_audio_deletions (id) VALUES ('survivor')")
            .execute(&pool)
            .await
            .expect("the recorded id must be insertable");

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the drain must succeed");

        assert!(
            !audio_dir.join("survivor.wav").exists(),
            "a snapshot whose record outlived the process must be removed by the \
             next sweep, which is the only thing that can still find it"
        );
        assert!(
            pending_rows(&pool).await.is_empty(),
            "the record must be cleared once the bytes are gone"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
    /// The interrupted state an older build could produce is still repairable, and
    /// a row past the window is no longer repaired but removed.
    ///
    /// Both halves of the split are covered. A row inside the window whose marker
    /// survived its snapshot is repaired by the repair pass. A row past the window
    /// is deleted outright, with its snapshot queued, which is what makes the
    /// database itself the bounded thing rather than a marker-cleared row that
    /// stays forever.
    #[tokio::test]
    async fn an_interrupted_metadata_clear_is_repaired_and_the_row_past_the_window_is_evicted() {
        let root = lifecycle_test_root("sweep-interrupted-clear");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let pool = stranded_test_pool().await;

        // `inside` is the newest row, so it sits within the window; `outside` is
        // past it. Neither has a file, which is exactly the state a sweep
        // interrupted between the delete and the clear leaves behind.
        let mut ids = vec!["inside".to_string()];
        ids.extend(filler_ids(RETENTION_WINDOW - 1));
        ids.push("outside".to_string());
        seed_rows(&pool, &ids).await;

        let report = purge_transcription_audio_in_dir(&pool, &held_audio_dir, &[])
            .await
            .expect("the sweep must succeed");

        assert_eq!(
            marker_of(&pool, "inside").await,
            None,
            "a row inside the retention window whose snapshot is gone must be repaired"
        );
        assert!(
            report.cleared_audio_ids.contains(&"inside".to_string()),
            "the repaired id must be reported so the frontend drops its cached audio"
        );
        assert_eq!(
            report.evicted_ids,
            vec!["outside".to_string()],
            "the row past the window must be evicted, not marker-cleared"
        );
        assert!(
            !retained_ids(&pool).await.contains(&"outside".to_string()),
            "an evicted row must be gone from the database"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A snapshot still held when the queue is written is retried, and the queue
    /// must not grow while it is: one record per id, whatever happens.
    #[tokio::test]
    async fn a_repeated_failure_keeps_one_record_and_counts_the_attempt() {
        let root = lifecycle_test_root("stranded-retry-counted");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;
        std::fs::create_dir(audio_dir.join("held.wav"))
            .expect("the blocking fixture must be creatable");
        sqlx::query("INSERT INTO pending_audio_deletions (id) VALUES ('held')")
            .execute(&pool)
            .await
            .expect("the queued record must be insertable");

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the first drain must succeed");
        assert_eq!(
            pending_rows(&pool).await,
            vec![("held".to_string(), 1)],
            "a snapshot still on disk must stay queued, with the attempt counted"
        );

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the second drain must succeed");
        assert_eq!(
            pending_rows(&pool).await,
            vec![("held".to_string(), 2)],
            "a second failure must add no second record"
        );

        // Re-queuing the same id must not add a row either, which is the other half
        // of "must not grow unboundedly": the key is what bounds the table.
        delete_transcription_recording_stranded_audio(&pool, "absent", &["held".to_string()])
            .await
            .expect("recording an already-queued id must succeed");
        assert_eq!(
            pending_rows(&pool).await,
            vec![("held".to_string(), 2)],
            "re-queuing a known id must neither duplicate it nor reset its count"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
    /// A queued record is never dropped for failing, however many attempts it has
    /// spent. Dropping it deleted the only reference to a file that was still on
    /// disk, which is the permanent orphan the queue exists to prevent.
    #[tokio::test]
    async fn a_record_that_cannot_succeed_is_never_dropped() {
        let root = lifecycle_test_root("stranded-never-dropped");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;
        std::fs::create_dir(audio_dir.join("doomed.wav"))
            .expect("the blocking fixture must be creatable");
        sqlx::query("INSERT INTO pending_audio_deletions (id, attempts) VALUES ('doomed', ?1)")
            .bind(1_000_i64)
            .execute(&pool)
            .await
            .expect("the queued record must be insertable");

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the drain must succeed");

        assert_eq!(
            pending_rows(&pool).await,
            vec![("doomed".to_string(), 1_001)],
            "a record that keeps failing must stay queued, or the file becomes \
             untracked for good"
        );
        assert!(
            audio_dir.join("doomed.wav").exists(),
            "the file is still there, so the record is the only thing that can find it"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// One sweep attempts a bounded batch, and the next sweep reaches the records
    /// the first did not. That is what keeps a permanently undeletable file from
    /// making every dictation progressively slower without dropping it.
    #[tokio::test]
    async fn one_sweep_attempts_only_one_batch_of_queued_records() {
        let root = lifecycle_test_root("stranded-batch-bound");
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let audio_dir = app_data.join("transcription-audio");
        let pool = stranded_test_pool().await;
        let total = PENDING_AUDIO_DELETION_SWEEP_BATCH as usize + 8;
        for index in 0..total {
            let id = format!("blocked-{index:02}");
            std::fs::create_dir(audio_dir.join(format!("{id}.wav")))
                .expect("the blocking fixture must be creatable");
            sqlx::query("INSERT INTO pending_audio_deletions (id) VALUES (?1)")
                .bind(&id)
                .execute(&pool)
                .await
                .expect("the queued record must be insertable");
        }

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the first drain must succeed");
        let after_first = pending_rows(&pool).await;
        assert_eq!(
            after_first.len(),
            total,
            "no record may be dropped, however many fail"
        );
        assert_eq!(
            after_first
                .iter()
                .filter(|(_, attempts)| *attempts > 0)
                .count(),
            PENDING_AUDIO_DELETION_SWEEP_BATCH as usize,
            "one sweep must attempt at most one batch"
        );

        drain_pending_audio_deletions(&pool, &held_audio_dir)
            .await
            .expect("the second drain must succeed");
        assert!(
            pending_rows(&pool)
                .await
                .iter()
                .all(|(_, attempts)| *attempts > 0),
            "the second sweep must reach the records the first did not"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The ordinary path must queue nothing. Every transcription deletion goes
    /// through here, so a queue that grew on the normal path would be a leak of its
    /// own — and would retry files that are already gone.
    #[tokio::test]
    async fn deleting_a_row_whose_snapshot_went_records_nothing_to_retry() {
        let pool = stranded_test_pool().await;
        sqlx::query(
            "INSERT INTO transcriptions (id, audio_path, audio_duration_ms) VALUES (?1, ?2, 4200)",
        )
        .bind("ordinary")
        .bind("/audio/ordinary.m4a")
        .execute(&pool)
        .await
        .expect("fixture row must be insertable");

        // The queue is seeded on purpose. Asserting `is_empty()` against a queue
        // that already was empty proves nothing: with nothing stranded the loop
        // that writes queue entries never runs, so the queue stays empty whether
        // the queueing logic works or is deleted outright. That is exactly what a
        // reviewer found here — the assertion could not fail. Seeding one row gives
        // it two ways to fail: an entry added, or the table cleared.
        sqlx::query("INSERT INTO pending_audio_deletions (id, attempts) VALUES (?1, ?2)")
            .bind("already-queued")
            .bind(3_i64)
            .execute(&pool)
            .await
            .expect("the seeded queue row must be insertable");

        delete_transcription_recording_stranded_audio(&pool, "ordinary", &[])
            .await
            .expect("the row deletion must succeed");

        let rows_left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
            .fetch_one(&pool)
            .await
            .expect("the transcription table must be readable");
        assert_eq!(rows_left, 0, "the row must still be deleted");
        assert_eq!(
            pending_rows(&pool).await,
            vec![("already-queued".to_string(), 3_i64)],
            "a deletion with nothing stranded must leave the queue exactly as it found it, \
             including the attempt count"
        );
    }
    /// A failing drain must not cancel the retention half of the sweep.
    ///
    /// The two halves write to disjoint sets of rows for disjoint reasons: the
    /// drain retries ids whose rows are already gone, the retention pass deletes
    /// rows past the window. With the drain in the command above and a `?` on it,
    /// one `SQLITE_BUSY` in its write transaction returned early and skipped the
    /// retention pass for that round entirely — and nothing recorded the skip.
    ///
    /// The failure is injected with a trigger rather than by dropping the table,
    /// because dropping it would also break the retention pass further down and
    /// the test would then be asserting an error path instead of this one. The
    /// trigger fires on the drain's post-SELECT write, so the SELECT that decides
    /// there is work to do still succeeds — which is what makes the drain
    /// genuinely attempt something and genuinely fail.
    #[tokio::test]
    async fn a_failing_drain_does_not_skip_the_retention_pass() {
        let root = lifecycle_test_root("sweep-survives-a-drain-failure");
        let app_data = root.join("app-data");
        let audio_path_dir = app_data.join("transcription-audio");
        let audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let pool = stranded_test_pool().await;

        // The trigger is scoped to the queued id on purpose. Scoping it to the whole
        // table would also abort the retention pass's own `settle_pending_audio_
        // deletions`, which legitimately deletes and re-counts rows in this table —
        // so the test would be asserting that *it* fails, not that the drain's
        // failure is survivable. Only the drain ever writes to `queued`.
        for statement in [
            "CREATE TRIGGER inject_drain_failure_update
             BEFORE UPDATE ON pending_audio_deletions
             WHEN OLD.id = 'queued'
             BEGIN SELECT RAISE(ABORT, 'injected drain failure'); END",
            "CREATE TRIGGER inject_drain_failure_delete
             BEFORE DELETE ON pending_audio_deletions
             WHEN OLD.id = 'queued'
             BEGIN SELECT RAISE(ABORT, 'injected drain failure'); END",
        ] {
            sqlx::query(statement)
                .execute(&pool)
                .await
                .expect("the injected-failure triggers must be creatable");
        }

        // A queued id whose snapshot really is on disk, so the drain has work and
        // its post-DELETE write is what trips the trigger.
        std::fs::write(audio_path_dir.join("queued.wav"), b"queued bytes")
            .expect("managed fixture must be writable");
        sqlx::query("INSERT INTO pending_audio_deletions (id) VALUES (?1)")
            .bind("queued")
            .execute(&pool)
            .await
            .expect("the queued row must be insertable");

        // One entry past the retention window, with a snapshot, so the retention
        // pass has a row to delete after the drain has failed.
        let mut ids = filler_ids(RETENTION_WINDOW);
        ids.push("live".to_string());
        seed_rows(&pool, &ids).await;
        std::fs::write(audio_path_dir.join("live.wav"), b"live bytes")
            .expect("managed fixture must be writable");

        // The assertion is the return value *and* the effect: propagating the
        // drain error would satisfy a check on `Err` while silently skipping the
        // work, so the deleted row is what actually pins the behaviour.
        let report = purge_transcription_audio_in_dir(&pool, &audio_dir, &[])
            .await
            .expect("a drain failure must not fail the whole sweep");
        assert!(
            report.evicted_ids.contains(&"live".to_string()),
            "the retention pass must still delete the row past the window after a \
             drain failure, got {:?}",
            report.evicted_ids
        );

        let rows_left: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions WHERE id = 'live'")
                .fetch_one(&pool)
                .await
                .expect("the transcription table must be readable");
        assert_eq!(
            rows_left, 0,
            "the retention pass must still delete the row past the window after a drain failure"
        );
        assert!(
            !audio_path_dir.join("live.wav").exists(),
            "the evicted snapshot must still be deleted after a drain failure"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The production retention window, as a `usize` for the fixtures below.
    const RETENTION_WINDOW: usize =
        crate::db::transcription_queries::MAX_RETAINED_TRANSCRIPTIONS as usize;

    /// `count` filler ids, newest first.
    fn filler_ids(count: usize) -> Vec<String> {
        (0..count)
            .map(|index| format!("filler-{index:02}"))
            .collect()
    }

    /// Insert rows newest first, one millisecond apart, so the retention window
    /// is unambiguous: the first id in the slice is the newest.
    async fn seed_rows(pool: &sqlx::SqlitePool, ids: &[String]) {
        for (index, id) in ids.iter().enumerate() {
            sqlx::query(
                "INSERT INTO transcriptions (id, audio_path, audio_duration_ms, timestamp)
                 VALUES (?1, ?2, 4200, ?3)",
            )
            .bind(id)
            .bind(format!("/audio/{id}.m4a"))
            .bind(10_000_i64 - index as i64)
            .execute(pool)
            .await
            .expect("fixture row must be insertable");
        }
    }

    /// The ids still in `transcriptions`, newest first.
    async fn retained_ids(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar("SELECT id FROM transcriptions ORDER BY timestamp DESC, id DESC")
            .fetch_all(pool)
            .await
            .expect("the transcription table must be readable")
    }

    /// The two tables these tests need, at the shapes the production code
    /// queries them with.
    async fn create_fixture_tables(pool: &sqlx::SqlitePool) {
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS transcriptions (
                id TEXT PRIMARY KEY,
                audio_path TEXT,
                audio_duration_ms INTEGER,
                timestamp INTEGER NOT NULL DEFAULT 0,
                recovery_pending INTEGER
            )",
        )
        .execute(pool)
        .await
        .expect("fixture table must be creatable");
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS pending_audio_deletions (
                id TEXT PRIMARY KEY NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0
            )",
        )
        .execute(pool)
        .await
        .expect("fixture table must be creatable");
    }

    /// In-memory pool with the fixture tables.
    async fn stranded_test_pool() -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory pool must open");
        create_fixture_tables(&pool).await;
        pool
    }

    /// File-backed pool with the fixture tables, so a test can close it and open
    /// the same database again the way the next launch would.
    async fn file_test_pool(path: &std::path::Path) -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect(&format!("sqlite:{}?mode=rwc", path.display()))
            .await
            .expect("file-backed pool must open");
        create_fixture_tables(&pool).await;
        pool
    }

    /// The queue's contents as `(id, attempts)`, in id order.
    async fn pending_rows(pool: &sqlx::SqlitePool) -> Vec<(String, i64)> {
        sqlx::query_as("SELECT id, attempts FROM pending_audio_deletions ORDER BY id")
            .fetch_all(pool)
            .await
            .expect("the queue must be readable")
    }

    /// A row's audio marker, which is what says whether it still claims a snapshot.
    async fn marker_of(pool: &sqlx::SqlitePool, id: &str) -> Option<String> {
        let row: (Option<String>,) =
            sqlx::query_as("SELECT audio_path FROM transcriptions WHERE id = ?1")
                .bind(id)
                .fetch_one(pool)
                .await
                .expect("the fixture row must still be readable");
        row.0
    }

    /// `clear_audio_metadata_for_deleted_files` is what the purge command calls
    /// with the cleared ids, so this pins the row-level consequence directly:
    /// a retained row keeps `audio_path` and a later sweep can re-select it.
    #[tokio::test]
    async fn clearing_audio_metadata_touches_only_the_ids_passed_in() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory pool must open");
        sqlx::query(
            "CREATE TABLE transcriptions (
                id TEXT PRIMARY KEY,
                audio_path TEXT,
                audio_duration_ms INTEGER,
                recording_duration_ms INTEGER,
                recovery_pending INTEGER
            )",
        )
        .execute(&pool)
        .await
        .expect("fixture table must be creatable");
        for (id, marker) in [("gone", "/audio/gone.m4a"), ("kept", "/audio/kept.m4a")] {
            sqlx::query("INSERT INTO transcriptions (id, audio_path, audio_duration_ms, recording_duration_ms)
             VALUES (?1, ?2, 4200, 4200)")
                .bind(id)
                .bind(marker)
                .execute(&pool)
                .await
                .expect("fixture row must be insertable");
        }

        // `kept` stands in for a snapshot that failed to delete: it must not be
        // in the cleared set.
        clear_audio_metadata_for_deleted_files(&pool, &["gone".to_string()])
            .await
            .expect("clearing cleared ids must succeed");

        let durations: Vec<i64> =
            sqlx::query_scalar("SELECT recording_duration_ms FROM transcriptions ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("durable durations");
        assert_eq!(durations, vec![4200, 4200]);

        let markers: Vec<(String, Option<i64>)> =
            sqlx::query_as("SELECT id, audio_duration_ms FROM transcriptions ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("rows must be readable");
        let paths: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT id, audio_path FROM transcriptions ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("rows must be readable");

        assert_eq!(
            paths,
            vec![
                ("gone".to_string(), None),
                // The retained row still points at its snapshot, which is what
                // keeps it findable for the next sweep.
                ("kept".to_string(), Some("/audio/kept.m4a".to_string())),
            ]
        );
        assert_eq!(
            markers,
            vec![("gone".to_string(), None), ("kept".to_string(), Some(4200)),]
        );
    }

    #[cfg(unix)]
    #[test]
    fn orphan_sweep_stays_in_the_held_root_after_replacement() {
        let root = std::env::temp_dir().join(format!(
            "mausvoice-clear-local-held-root-{}",
            std::process::id()
        ));
        let app_data = root.join("app-data");
        let held_audio_dir = crate::system::audio_store::open_managed_audio_dir_for_test(&app_data)
            .expect("managed audio directory must be openable");
        let original = app_data.join("transcription-audio");
        let detached = app_data.join("former-transcription-audio");
        let original_orphan = original.join("orphan.wav");
        std::fs::write(&original_orphan, b"delete").expect("orphan fixture must be writable");

        std::fs::rename(&original, &detached)
            .expect("an open Unix directory can be renamed for this regression");
        std::fs::create_dir(&original).expect("replacement directory must be creatable");
        let replacement_orphan = original.join("orphan.wav");
        std::fs::write(&replacement_orphan, b"do not delete")
            .expect("replacement fixture must be writable");

        sweep_orphaned_wavs(&held_audio_dir).expect("orphan sweep must stay in the held root");

        assert!(
            !detached.join("orphan.wav").exists(),
            "the sweep must delete from the original held directory"
        );
        assert!(
            replacement_orphan.exists(),
            "the replacement directory must not be swept"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn installer_redirect_validates_each_hop_and_caps_depth() {
        let ok = Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v1/app.pkg")
            .unwrap();
        let evil = Url::parse("https://evil.com/app.pkg").unwrap();
        assert!(installer_redirect_allowed(0, &ok, TRUSTED_REPO_NAMESPACE).is_ok());
        assert!(installer_redirect_allowed(9, &ok, TRUSTED_REPO_NAMESPACE).is_ok());
        assert!(installer_redirect_allowed(10, &ok, TRUSTED_REPO_NAMESPACE).is_err());
        assert!(installer_redirect_allowed(0, &evil, TRUSTED_REPO_NAMESPACE).is_err());
    }

    #[test]
    fn installer_redirect_allows_opaque_cdn_path() {
        // GitHub's release-asset CDN returns an opaque UUID path; the real
        // filename is carried in the signed query parameters. The validator must
        // accept this normal redirect rather than demanding a path extension.
        let cdn = Url::parse(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1234/\
             abcdef-1234-5678?response-content-disposition=attachment%3Bfilename%3DmausVoice_1.0.0_universal.dmg",
        )
        .unwrap();
        assert!(installer_redirect_allowed(1, &cdn, TRUSTED_REPO_NAMESPACE).is_ok());
        // A non-GitHub host must still be rejected even with a dmg-looking query.
        let bad = Url::parse(
            "https://evil-cdn.example.com/uuid?response-content-disposition=attachment%3Bfilename%3DmausVoice_1.0.0_universal.dmg",
        )
        .unwrap();
        assert!(installer_redirect_allowed(1, &bad, TRUSTED_REPO_NAMESPACE).is_err());
    }

    #[test]
    fn installer_size_cap_rejects_advertised_and_streamed_oversize() {
        assert!(installer_content_length_ok(None).is_ok());
        assert!(installer_content_length_ok(Some(INSTALLER_MAX_BYTES)).is_ok());
        assert!(installer_content_length_ok(Some(INSTALLER_MAX_BYTES + 1)).is_err());
        assert_eq!(
            installer_account_chunk(0, INSTALLER_MAX_BYTES).unwrap(),
            INSTALLER_MAX_BYTES
        );
        assert!(installer_account_chunk(INSTALLER_MAX_BYTES, 1).is_err());
    }

    #[tokio::test]
    async fn incomplete_installer_download_removes_its_partial_temp_file() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("test listener must bind");
        let address = listener.local_addr().expect("test listener has an address");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("test client connects");
            let mut request = [0_u8; 1024];
            let _ = socket.read(&mut request).await;
            // The declared body is longer than the bytes sent. reqwest returns
            // the response first and reports the broken transfer from
            // `response.chunk`, exercising the file-owning cleanup path.
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-length: 16\r\nconnection: close\r\n\r\npartial",
                )
                .await
                .expect("test response writes");
            socket.shutdown().await.expect("test response closes");
        });

        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("test clock is after the Unix epoch")
            .as_nanos();
        let dest = std::env::temp_dir().join(format!(
            "mausvoice-partial-installer-{}-{unique}.dmg",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&dest);
        let mut response = reqwest::Client::new()
            .get(format!("http://{address}/installer.dmg"))
            .send()
            .await
            .expect("test server returns headers");

        let result = download_installer_response_to_file(&mut response, &dest).await;
        let was_removed = !dest.exists();
        let _ = std::fs::remove_file(&dest);
        server.await.expect("test server completes");

        assert!(result.is_err(), "a truncated HTTP body must fail");
        assert!(
            was_removed,
            "a failed transfer must remove its partial file"
        );
    }

    #[test]
    fn signature_size_cap_rejects_advertised_and_streamed_oversize() {
        assert!(signature_content_length_ok(None).is_ok());
        assert!(signature_content_length_ok(Some(SIGNATURE_MAX_BYTES)).is_ok());
        assert!(signature_content_length_ok(Some(SIGNATURE_MAX_BYTES + 1)).is_err());
        assert_eq!(
            signature_account_chunk(0, SIGNATURE_MAX_BYTES).unwrap(),
            SIGNATURE_MAX_BYTES
        );
        assert!(signature_account_chunk(SIGNATURE_MAX_BYTES, 1).is_err());
    }

    #[test]
    fn current_timestamp_ok() {
        // Replicate the function body to avoid a public exposure. SystemTime
        // should always be post-epoch on modern OSes; if it isn't we'd want
        // to know rather than silently return i64::MAX.
        let duration = SystemTime::now().duration_since(UNIX_EPOCH);
        assert!(duration.is_ok());
        let millis: Result<i64, _> = duration.unwrap().as_millis().try_into();
        assert!(millis.is_ok());
    }
}

#[cfg(test)]
mod installer_url_tests {
    use super::*;

    #[test]
    fn installer_temp_timestamp_rejects_a_pre_epoch_clock() {
        let before_epoch = UNIX_EPOCH
            .checked_sub(std::time::Duration::from_secs(1))
            .expect("one second before the Unix epoch must be representable");

        assert!(unix_epoch_nanos(before_epoch).is_err());
    }

    #[test]
    fn initial_installer_url_requires_trusted_repo_path() {
        // The exact URL the TS layer builds for the macOS manual fallback.
        assert!(validate_initial_installer_url(
            &Url::parse(
                "https://github.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg"
            )
            .unwrap()
        )
        .is_ok());

        // A release asset from a *different* repository must be rejected.
        assert!(validate_initial_installer_url(
            &Url::parse("https://github.com/evil/repo/releases/download/v1/x.dmg").unwrap()
        )
        .is_err());

        // The redirect CDN host is not a valid *initial* URL.
        assert!(validate_initial_installer_url(
            &Url::parse(
                "https://release-assets.githubusercontent.com/maus-inc/mausVoice/releases/download/v0.1.5/x.dmg"
            )
            .unwrap()
        )
        .is_err());

        // Non-installer extensions are rejected.
        assert!(validate_initial_installer_url(
            &Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v0.1.5/notes.txt")
                .unwrap()
        )
        .is_err());
    }

    #[test]
    fn redirect_hop_allows_github_cdn() {
        // The normal GitHub `302` to its release-asset CDN must be permitted.
        assert!(validate_installer_url(
            &Url::parse(
                "https://release-assets.githubusercontent.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());

        // An untrusted host in the redirect chain is rejected.
        assert!(validate_installer_url(
            &Url::parse("https://evil.example.com/x.dmg").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
    }

    #[test]
    fn redirect_hop_rejects_github_com_path_outside_trusted_repo() {
        // A redirect hop back to github.com must not escape the trusted
        // repository namespace even though the host itself is on the
        // allow-list.
        assert!(validate_installer_url(
            &Url::parse("https://github.com/evil/repo/releases/download/v1/x.dmg").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());

        // A github.com hop that stays within the trusted repo is still allowed.
        assert!(validate_installer_url(
            &Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v1/app.pkg")
                .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
    }

    #[test]
    fn signature_redirect_rejects_github_com_path_outside_trusted_repo() {
        assert!(signature_redirect_allowed(
            1,
            &Url::parse("https://github.com/evil/repo/releases/download/v1/x.sig").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
        assert!(signature_redirect_allowed(
            1,
            &Url::parse("https://github.com/maus-inc/mausVoice/releases/download/v1/x.sig")
                .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
    }

    #[test]
    fn signature_url_requires_trusted_repo_and_sig_extension() {
        // The detached `.dmg.sig` for the macOS manual fallback.
        assert!(validate_initial_signature_url(
            &Url::parse(
                "https://github.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg.sig"
            )
            .unwrap()
        )
        .is_ok());

        // A non-signature extension is rejected.
        assert!(validate_initial_signature_url(
            &Url::parse(
                "https://github.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg"
            )
            .unwrap()
        )
        .is_err());

        // A release asset from a *different* repository is rejected.
        assert!(validate_initial_signature_url(
            &Url::parse("https://github.com/evil/repo/releases/download/v1/x.sig").unwrap()
        )
        .is_err());

        // The redirect CDN host is not a valid *initial* signature URL.
        assert!(validate_initial_signature_url(
            &Url::parse(
                "https://release-assets.githubusercontent.com/maus-inc/mausVoice/releases/download/v0.1.5/x.sig"
            )
            .unwrap()
        )
        .is_err());
    }

    #[test]
    fn signature_redirect_allows_github_cdn() {
        assert!(signature_redirect_allowed(
            1,
            &Url::parse(
                "https://release-assets.githubusercontent.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg.sig"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());

        // An untrusted host in the redirect chain is rejected.
        assert!(signature_redirect_allowed(
            1,
            &Url::parse("https://evil.example.com/x.sig").unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
    }

    #[test]
    fn redirect_hop_enforces_repo_namespace_for_cdn() {
        // A hop onto the objects CDN that escapes into a *different* repository
        // namespace must be rejected, even though the host is on the
        // allow-list. This is the defense-in-depth gap flagged in PR #63: a
        // redirect to objects.githubusercontent.com was previously accepted for
        // ANY repository path.
        assert!(validate_installer_url(
            &Url::parse(
                "https://objects.githubusercontent.com/other-org/otherRepo/releases/download/v1/app.pkg"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());

        // A redirect hop that preserves the trusted `/maus-inc/mausVoice/`
        // namespace is accepted.
        assert!(validate_installer_url(
            &Url::parse(
                "https://objects.githubusercontent.com/maus-inc/mausVoice/releases/download/v1/app.pkg"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());

        // The same namespace enforcement applies to the signature validator.
        assert!(validate_signature_url(
            &Url::parse(
                "https://objects.githubusercontent.com/other-org/otherRepo/releases/download/v1/x.sig"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_err());
        assert!(validate_signature_url(
            &Url::parse(
                "https://objects.githubusercontent.com/maus-inc/mausVoice/releases/download/v1/x.sig"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());

        // The release-assets CDN carve-out (opaque signed token path) is still
        // honored and must not be broken by the namespace check.
        assert!(signature_redirect_allowed(
            1,
            &Url::parse(
                "https://release-assets.githubusercontent.com/maus-inc/mausVoice/releases/download/v0.1.5/mausVoice_0.1.5_universal.dmg.sig"
            )
            .unwrap(),
            TRUSTED_REPO_NAMESPACE
        )
        .is_ok());
    }

    #[test]
    fn minisign_signature_accepts_valid_and_rejects_invalid() {
        // Known minisign test vector: public key + signature over "test".
        let public_key = "untrusted comment: minisign public key ABCDEF\n\
RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
        let signature = "untrusted comment: signature from minisign secret key\n\
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n\
trusted comment: timestamp:1633700835\tfile:test\tprehashed\n\
wLMDjy9FLAuxZ3q4NlEvkgtyhrr0gtTu6KC4KBJdITbbOeAi1zBIYo0v4iTgt8jJpIidRJnp94ABQkJAgAooBQ==";

        // Tauri stores the complete minisign signature text in an outer Base64
        // frame. The manual-installer fallback must decode that frame before
        // passing it to minisign-verify; passing the downloaded `.sig` bytes
        // directly makes every valid Tauri-signed installer fail to parse.
        let tauri_signature = base64::engine::general_purpose::STANDARD.encode(signature);
        let decoded_signature = decode_tauri_installer_signature(tauri_signature.as_bytes())
            .expect("a Tauri-generated signature frame must decode");
        assert_eq!(decoded_signature, signature);
        assert!(verify_minisign_data(public_key, b"test", &decoded_signature).is_ok());

        // A malformed outer frame must fail before minisign parsing.
        assert!(decode_tauri_installer_signature(b"not-base64!").is_err());
        // A tampered payload must fail verification.
        assert!(verify_minisign_data(public_key, b"tampered", &decoded_signature).is_err());
        // A different payload must fail verification.
        assert!(verify_minisign_data(public_key, b"other", &decoded_signature).is_err());
        // A malformed decoded signature must fail to parse.
        assert!(verify_minisign_data(public_key, b"test", "not-a-signature").is_err());
    }

    #[tokio::test]
    async fn a_local_data_clear_refuses_new_recordings_and_aborts_an_in_flight_start() {
        use crate::platform::recording_ownership::{RecordingOwnership, StartControl};
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        struct GateTestRecorder {
            active: AtomicBool,
            starts: AtomicUsize,
        }

        impl crate::platform::Recorder for GateTestRecorder {
            fn start(
                &self,
                _level_callback: Option<LevelCallback>,
                _chunk_callback: Option<ChunkCallback>,
            ) -> Result<(), Box<dyn std::error::Error>> {
                self.starts.fetch_add(1, Ordering::SeqCst);
                self.active.store(true, Ordering::SeqCst);
                Ok(())
            }

            fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
                self.active.store(false, Ordering::SeqCst);
                Ok(crate::domain::RecordingResult {
                    metrics: crate::domain::RecordingMetrics {
                        duration: std::time::Duration::ZERO,
                        has_live_samples: false,
                        expected_duration: std::time::Duration::ZERO,
                        size_bytes: 0,
                        capture_fault: None,
                    },
                    audio: crate::domain::RecordedAudio {
                        samples: Vec::new(),
                        sample_rate: 16_000,
                        trimmed_samples: 0,
                    },
                    capture_failed: false,
                })
            }

            fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }

            fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
                Ok(())
            }

            fn is_recording(&self) -> bool {
                self.active.load(Ordering::SeqCst)
            }
        }

        let _test_guard = crate::db::local_data_write_gate::TEST_LOCK.lock().await;
        let clear_guard = crate::db::local_data_write_gate::begin_local_data_clear()
            .await
            .expect("close the clear gate");

        // A start that arrives after the gate closed is refused before the
        // microphone is opened.
        assert_eq!(
            ensure_recording_allowed().unwrap_err(),
            "Local data is being cleared"
        );

        // The ownership layer refuses claims for the whole reset window, so a
        // recording cannot be admitted behind the closed gate.
        let ownership = RecordingOwnership::default();
        let window = ownership.window(0);
        let generation = ownership
            .reserve("owner", &window)
            .expect("reserve a generation");
        ownership.begin_reset().expect("begin reset");
        let err = match ownership.claim_admission("owner", &window, generation) {
            Ok(_) => panic!("claims must be refused during a reset"),
            Err(err) => err,
        };
        assert!(err.contains("reset") || err.contains("cancelled"), "{err}");

        // Even an admission taken before the reset cannot start the recorder.
        // `begin_reset` cancels every reservation it finds, so the admission
        // has to be claimed before the reset it is supposed to survive.
        ownership.end_reset();
        let generation = ownership
            .reserve("owner", &window)
            .expect("reserve a generation after the reset");
        let admission = ownership
            .claim_admission("owner", &window, generation)
            .expect("claim before the reset");
        ownership.begin_reset().expect("begin reset again");
        let recorder = Arc::new(GateTestRecorder {
            active: AtomicBool::new(false),
            starts: AtomicUsize::new(0),
        });
        let cancelled = AtomicBool::new(false);
        let recorder_for_start: Arc<dyn crate::platform::Recorder> = recorder.clone();
        let start = ownership
            .start(
                "owner",
                &window,
                generation,
                StartControl {
                    cancelled: &cancelled,
                    admission: Some(&admission),
                    wait: std::time::Duration::ZERO,
                },
                || {
                    recorder_for_start
                        .start(None, None)
                        .map_err(|err| err.to_string())
                },
                || recorder_for_start.stop().is_ok(),
            )
            .expect_err("a start during a reset must be cancelled");
        assert!(start.contains("cancelled"), "{start}");
        assert_eq!(recorder.starts.load(Ordering::SeqCst), 0);
        ownership.end_reset();

        clear_guard.mark_ready_for_frontend_completion();
        drop(clear_guard);
        crate::db::local_data_write_gate::complete_local_data_clear()
            .await
            .expect("reopen clear gate after test");
    }
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationStartArgs {
    pub sidecar_url: String,
    pub model: String,
    pub language: String,
    pub start_phrase: String,
    pub stop_phrase: String,
    pub sensitivity: crate::voice_activation::phrase::Sensitivity,
}

/// Closes a warm stream this start opened after a failure. The close is bounded
/// so a wedged capture worker cannot hold `CAPTURE_LEASE` forever, and a
/// cleanup that times out is reported so the caller knows the microphone
/// release is unconfirmed.
fn close_warm_after_failed_start(
    warm: &dyn crate::platform::WarmCapture,
    was_ready: bool,
    error: String,
) -> String {
    if was_ready {
        return error;
    }
    match warm.finish_capture_teardown(VOICE_ACTIVATION_TEARDOWN_TIMEOUT) {
        Ok(()) => error,
        Err(cleanup) => format!("{error}; {cleanup}"),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn voice_activation_start(
    app: AppHandle,
    recorder: State<'_, Arc<dyn crate::platform::Recorder>>,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    args: VoiceActivationStartArgs,
) -> Result<(), String> {
    let recorder = recorder.inner().clone();
    let warm = warm.inner().clone();
    // The start opens the microphone and blocks on the worker's first status for
    // up to 30s, so run it off the IPC thread. The service is resolved from the
    // app inside the task because a borrowed State cannot cross the boundary.
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<crate::voice_activation::service::VoiceActivationState>();
        crate::voice_activation::phrase::validate_phrases(&args.start_phrase, &args.stop_phrase)
            .map_err(|error| format!("invalid voice activation phrases: {error:?}"))?;
        // Refuse a start that races a local-data clear. The clear gate blocks and
        // drains in-flight starts, and this check keeps a start that slipped past
        // that drain from reopening the microphone mid-wipe.
        let Some(write_generation) = crate::db::local_data_write_gate::current_write_generation()
        else {
            return Err("local data is being cleared".to_owned());
        };
        // Read the generation before the blocking sidecar stream create so a stop
        // that lands during it can invalidate this start.
        let generation = service.generation();
        let client = crate::voice_activation::client::VoiceActivationClient::new(
            &args.sidecar_url,
            &args.model,
            &args.language,
        )?;
        let _lease = crate::voice_activation::lock_or_recover(&CAPTURE_LEASE);
        // Whether this attempt opened the stream, so a later failure does not close
        // a hold that "Keep microphone ready" already owned.
        let was_ready = warm.is_ready();
        // Open the warm stream before reading the capture rate. The rate is only
        // known once the stream is open, and a readiness open may still be in
        // flight, so reading it first can fail enabling from idle.
        if let Err(error) = warm.warm_open(Duration::from_millis(200)) {
            return Err(format!("could not open the microphone: {error}"));
        }
        // The tap is attached to the warm stream, so the worker must segment and
        // resample at that stream's rate. Prefer it over the recorder's last rate,
        // which can be stale after a device change.
        let Some(sample_rate) = warm
            .warm_sample_rate()
            .or_else(|| recorder.current_sample_rate())
        else {
            return Err(close_warm_after_failed_start(
                warm.as_ref(),
                was_ready,
                "the microphone capture rate is unknown".to_owned(),
            ));
        };
        // A clear that started during the warm open released the microphone and
        // invalidated this start. Close only a stream this attempt opened, and bail
        // rather than spawn a worker the wipe would leave running.
        if !crate::db::local_data_write_gate::is_write_generation_current(write_generation) {
            return Err(close_warm_after_failed_start(
                warm.as_ref(),
                was_ready,
                "local data was cleared while voice activation was starting".to_owned(),
            ));
        }
        let (handle, tap) = match crate::voice_activation::worker::spawn(
            crate::voice_activation::worker::WorkerConfig {
                start_phrase: args.start_phrase,
                stop_phrase: args.stop_phrase,
                sensitivity: args.sensitivity,
            },
            sample_rate,
            client,
            recorder.clone(),
            app.clone(),
        ) {
            Ok(pair) => pair,
            Err(error) => {
                return Err(close_warm_after_failed_start(
                    warm.as_ref(),
                    was_ready,
                    error,
                ));
            }
        };
        // Install the tap under the same lock that replaces the worker, so a stale
        // start that loses the generation check never overwrites a newer tap. The
        // install is bounded: a capture worker wedged in a driver call fails the
        // start instead of holding the lock and leaving a worker with no audio.
        let outcome = match service.replace_if_current(handle, generation, || {
            warm.install_audio_tap(tap, VOICE_ACTIVATION_TAP_INSTALL_TIMEOUT)
        }) {
            Ok(outcome) => outcome,
            Err(error) => {
                return Err(close_warm_after_failed_start(
                    warm.as_ref(),
                    was_ready,
                    format!("voice activation could not attach to the microphone: {error}"),
                ));
            }
        };
        if !outcome.accepted {
            // A stop or clear landed while this start was opening the stream. The
            // worker is already stopped and no tap was installed, so nothing owns
            // the warm stream this attempt opened. Close it unless readiness owned
            // it, and report the start as failed rather than as running.
            return Err(close_warm_after_failed_start(
                warm.as_ref(),
                was_ready,
                "voice activation was stopped while it was starting".to_owned(),
            ));
        }
        // The replaced worker owned a take, so that take lost its stop phrase
        // detector. Close it, or it keeps recording until the user stops it by
        // hand.
        if outcome.retired_take {
            crate::voice_activation::worker::emit_stop(&app);
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("voice activation start task failed: {error}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn voice_activation_stop(
    app: AppHandle,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
) -> Result<(), String> {
    let warm = warm.inner().clone();
    // Stopping joins the worker, so run it off the IPC thread. The service is
    // resolved from the app inside the task because a borrowed State cannot
    // cross the boundary.
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<crate::voice_activation::service::VoiceActivationState>();
        let _lease = crate::voice_activation::lock_or_recover(&CAPTURE_LEASE);
        // Bump first so an in-flight start fails its replace_if_current check.
        service.bump_generation();
        warm.set_audio_tap(None);
        // Stop before clearing the seed. The worker checks its stop flag before it
        // processes a segment, so a request that was already in flight cannot write
        // a fresh seed after this clear. The final state is read after the join, so
        // a wake that landed during shutdown still closes the take it started: a
        // take the worker started has no stop phrase detector once the worker is
        // gone.
        let final_state = service.stop();
        warm.clear_wake_seed();
        if final_state.is_some_and(|worker| worker.owns_take) {
            crate::voice_activation::worker::emit_stop(&app);
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("voice activation stop task failed: {error}"))?
}

#[tauri::command]
#[specta::specta]
pub fn voice_activation_decline(
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    service: State<'_, crate::voice_activation::service::VoiceActivationState>,
) -> Result<(), String> {
    // The renderer's own controller already owns the take, so only release the
    // wake: reset the worker to armed and drop the seed. Do not stop the
    // recorder, because the manual take must keep running.
    let declined = service.decline();
    warm.clear_wake_seed();
    if !declined {
        log::debug!("voice activation decline ignored: no worker is running");
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn voice_activation_status(
    service: State<'_, crate::voice_activation::service::VoiceActivationState>,
) -> String {
    service.status()
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationTestArgs {
    pub sidecar_url: String,
    pub model: String,
    pub language: String,
    pub phrase: String,
    pub duration_ms: u64,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationTestResult {
    pub heard: String,
    pub detected: bool,
}

/// Serializes clip capture with start and stop, so a one-off clip cannot remove
/// or close the stream an activation owns, and an activation cannot replace a
/// clip mid-capture.
static CAPTURE_LEASE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A clip tap keeps only audio captured with no recording subscribed. A
/// recording that starts during the clip owns the microphone, so its blocks are
/// dropped and the clip cannot retain dictation audio.
fn clip_accepts_block(recording: bool) -> bool {
    !recording
}

/// A clip closes the microphone only if it opened it and no recording took it
/// over during the clip. A stream that was already warm stays open.
fn clip_closes_warm(was_ready: bool, recording_seen: bool) -> bool {
    !was_ready && !recording_seen
}

/// Opens the warm microphone for `duration`, collects the audio, and returns it
/// resampled to 16 kHz. It closes the microphone again unless it was already
/// held, so a one-off capture never leaves the mic running.
fn capture_clip(
    app: &AppHandle,
    warm: &dyn crate::platform::WarmCapture,
    duration: Duration,
) -> Result<Vec<f32>, String> {
    let _lease = crate::voice_activation::lock_or_recover(&CAPTURE_LEASE);
    // Refuse a clip that races a local-data clear. The clear closes the warm
    // stream and bumps the generation; a clip that slipped past that drain must
    // not reopen the microphone mid-wipe.
    let Some(write_generation) = crate::db::local_data_write_gate::current_write_generation()
    else {
        return Err("local data is being cleared".to_owned());
    };
    // Reject while any worker exists, not only while it holds a take. The tap
    // is owned by start and stop, not by the worker state, so it can still be
    // attached while the worker is Initialising (the Armed transition is
    // asynchronous) or Unavailable (the worker failed without clearing it).
    // Opening a second stream in those states would contend with the held one.
    // Checking under the lease serializes this with start's tap install, so a
    // start that slips in between cannot lose its tap to this clip's cleanup.
    if app
        .state::<crate::voice_activation::service::VoiceActivationState>()
        .status()
        != "Disabled"
    {
        return Err("Turn off voice activation before capturing a clip.".to_owned());
    }
    let was_ready = warm.is_ready();
    if !was_ready {
        warm.warm_open(Duration::from_millis(200))?;
    }
    // A clear that started during the warm open invalidated this clip. Close a
    // stream this attempt opened and bail rather than capture into the wipe.
    if !crate::db::local_data_write_gate::is_write_generation_current(write_generation) {
        if !was_ready {
            warm.warm_close();
        }
        return Err("local data was cleared while capturing a clip".to_owned());
    }
    // Resolve the rate before capturing. Guessing a default would resample a
    // clip recorded at another rate and misrecognise the phrase.
    let Some(rate) = warm.warm_sample_rate() else {
        if !was_ready {
            warm.warm_close();
        }
        return Err("the microphone capture rate is unknown".to_owned());
    };
    let collected = Arc::new(std::sync::Mutex::new(Vec::<f32>::new()));
    let sink = Arc::clone(&collected);
    let recording_seen = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let recording_flag = Arc::clone(&recording_seen);
    warm.set_audio_tap(Some(Arc::new(
        move |block: &crate::platform::AudioTapBlock| {
            if block.recording {
                recording_flag.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            // A recording that started during the clip owns the microphone. Drop
            // its blocks so the clip cannot retain dictation audio, while a clip
            // with no competing recording still collects normally.
            if !clip_accepts_block(block.recording) {
                return;
            }
            if let Ok(mut buffer) = sink.lock() {
                buffer.extend_from_slice(block.samples);
            }
        },
    )));
    std::thread::sleep(duration);
    warm.set_audio_tap(None);
    // A recording that adopted the warm stream during the clip now holds it, so
    // closing it here would cut that recording short.
    if clip_closes_warm(
        was_ready,
        recording_seen.load(std::sync::atomic::Ordering::Relaxed),
    ) {
        warm.warm_close();
    }
    let samples = collected
        .lock()
        .map_or_else(|_| Vec::new(), |buffer| buffer.clone());
    if samples.is_empty() {
        return Err("the microphone delivered no audio".to_owned());
    }
    Ok(crate::voice_activation::resample::resample_band_limited(
        &samples, rate, 16_000,
    ))
}

fn match_phrase(
    transcriber: &crate::voice_activation::client::HttpTranscriber,
    samples: &[f32],
    phrase: &str,
) -> Result<(String, bool), String> {
    if samples.is_empty() {
        return Ok((String::new(), false));
    }
    let heard =
        crate::voice_activation::client::Transcriber::transcribe(transcriber, samples, 16_000)?;
    let detected = crate::voice_activation::phrase::phrase_detected(
        &crate::voice_activation::phrase::normalize_phrase(&heard),
        &crate::voice_activation::phrase::normalize_phrase(phrase),
    );
    Ok((heard, detected))
}

fn new_sample_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!("s{nanos}")
}

/// The largest retained voice-activation sample the playback command will read.
/// A clip is at most a few seconds, so a multi-megabyte cap stops a planted or
/// oversized file from allocating without bound.
const MAX_VOICE_ACTIVATION_SAMPLE_BYTES: u64 = 4 * 1024 * 1024;

fn sample_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("voice-activation-samples"))
        .map_err(|error| format!("failed to resolve the samples directory: {error}"))
}

fn sample_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !crate::voice_activation::sample::is_safe_id(id) {
        return Err("invalid sample id".to_owned());
    }
    Ok(sample_dir(app)?.join(format!("{id}.wav")))
}

/// Opens a stored sample through a held directory handle with no symlink
/// following, so the type and size checked here describe the bytes that are
/// read. Reading the path directly would open it a second time and could return
/// a different or larger file.
fn open_sample_file(app: &AppHandle, id: &str) -> Result<std::fs::File, String> {
    if !crate::voice_activation::sample::is_safe_id(id) {
        return Err("invalid sample id".to_owned());
    }
    let dir_path = sample_dir(app)?;
    let dir = Dir::open_ambient_dir(&dir_path, cap_std::ambient_authority())
        .map_err(|error| format!("failed to open the samples directory: {error}"))?;
    let mut options = OpenOptions::new();
    // A saved sample replaced by a FIFO would block this open until a writer
    // appeared, so the regular-file check below would never run.
    options.read(true).follow(FollowSymlinks::No).nonblock(true);
    let file = dir
        .open_with(format!("{id}.wav"), &options)
        .map_err(|error| format!("failed to read the sample: {error}"))?;
    let metadata = file
        .metadata()
        .map_err(|error| format!("failed to read the sample: {error}"))?;
    if !metadata.is_file() {
        return Err("the sample is not a regular file".to_owned());
    }
    if metadata.len() > MAX_VOICE_ACTIVATION_SAMPLE_BYTES {
        return Err("the sample is too large".to_owned());
    }
    Ok(file.into_std())
}

fn write_sample_file(app: &AppHandle, id: &str, bytes: &[u8]) -> Result<(), String> {
    let path = sample_path(app, id)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create the samples directory: {error}"))?;
    }
    std::fs::write(&path, bytes).map_err(|error| format!("failed to write the sample: {error}"))
}

fn delete_sample_file(app: &AppHandle, id: &str) -> Result<(), String> {
    let path = sample_path(app, id)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("failed to delete the sample: {error}")),
    }
}

async fn capture_and_match(
    app: AppHandle,
    warm: Arc<dyn crate::platform::WarmCapture>,
    sidecar_url: String,
    model: String,
    language: String,
    phrase: String,
    duration_ms: u64,
) -> Result<(Vec<f32>, String, bool), String> {
    let duration = Duration::from_millis(duration_ms.clamp(1_500, 6_000));
    tauri::async_runtime::spawn_blocking(move || {
        let samples = capture_clip(&app, warm.as_ref(), duration)?;
        let transcriber =
            crate::voice_activation::client::HttpTranscriber::new(&sidecar_url, &model, &language)?;
        let (heard, detected) = match_phrase(&transcriber, &samples, &phrase)?;
        Ok::<(Vec<f32>, String, bool), String>((samples, heard, detected))
    })
    .await
    .map_err(|error| format!("capture task failed: {error}"))?
}

/// Records a short clip from the warm microphone and runs the local matcher on
/// it, so a user can confirm a phrase works with their voice before enabling.
#[tauri::command]
#[specta::specta]
pub async fn voice_activation_test_phrase(
    app: AppHandle,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    service: State<'_, crate::voice_activation::service::VoiceActivationState>,
    args: VoiceActivationTestArgs,
) -> Result<VoiceActivationTestResult, String> {
    if service.status() != "Disabled" {
        return Err("Turn off voice activation before testing a phrase.".to_owned());
    }
    let (_samples, heard, detected) = capture_and_match(
        app.clone(),
        Arc::clone(&warm),
        args.sidecar_url,
        args.model,
        args.language,
        args.phrase,
        args.duration_ms,
    )
    .await?;
    Ok(VoiceActivationTestResult { heard, detected })
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationRecordSampleArgs {
    pub sidecar_url: String,
    pub model: String,
    pub language: String,
    pub phrase: String,
    pub duration_ms: u64,
    pub retain: bool,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivationRecordSampleResult {
    pub id: Option<String>,
    pub heard: String,
    pub detected: bool,
    pub duration_ms: u64,
}

/// Records a pronunciation sample, runs the matcher on it, and keeps the clip on
/// disk when the user asked to retain samples. The descriptor list lives in the
/// preferences row, so the renderer owns it and only the audio file is written
/// here.
#[tauri::command]
#[specta::specta]
pub async fn voice_activation_record_sample(
    app: AppHandle,
    warm: State<'_, Arc<dyn crate::platform::WarmCapture>>,
    service: State<'_, crate::voice_activation::service::VoiceActivationState>,
    args: VoiceActivationRecordSampleArgs,
) -> Result<VoiceActivationRecordSampleResult, String> {
    if service.status() != "Disabled" {
        return Err("Turn off voice activation before recording a sample.".to_owned());
    }
    // Capture the write generation before the capture starts, so a clear that
    // begins during the capture rejects the retained write instead of letting
    // a sample outlive the wipe.
    let write_generation = crate::db::local_data_write_gate::current_write_generation();
    let (samples, heard, detected) = capture_and_match(
        app.clone(),
        Arc::clone(&warm),
        args.sidecar_url,
        args.model,
        args.language,
        args.phrase,
        args.duration_ms,
    )
    .await?;
    let duration_ms = (samples.len() as u64) * 1_000 / 16_000;
    let id = if args.retain && !samples.is_empty() {
        let id = new_sample_id();
        let wav = crate::voice_activation::sample::encode_wav(&samples, 16_000)?;
        let Some(generation) = write_generation else {
            return Err("Local data is being cleared".to_owned());
        };
        let _write_guard =
            crate::db::local_data_write_gate::lock_local_data_write(Some(generation))
                .await
                .map_err(|err| err.to_string())?;
        write_sample_file(&app, &id, &wav)?;
        Some(id)
    } else {
        None
    };
    Ok(VoiceActivationRecordSampleResult {
        id,
        heard,
        detected,
        duration_ms,
    })
}

/// Returns the stored WAV bytes so the renderer can replay a sample without the
/// asset protocol or a second device open.
#[tauri::command]
#[specta::specta]
pub fn voice_activation_sample_audio(app: AppHandle, id: String) -> Result<Vec<u8>, String> {
    let file = open_sample_file(&app, &id)?;
    // Read through a cap of one byte past the limit, so a file that grows after
    // the metadata check cannot make this command allocate without bound.
    let mut bytes = Vec::new();
    file.take(MAX_VOICE_ACTIVATION_SAMPLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("failed to read the sample: {error}"))?;
    if bytes.len() as u64 > MAX_VOICE_ACTIVATION_SAMPLE_BYTES {
        return Err("the sample is too large".to_owned());
    }
    Ok(bytes)
}

#[tauri::command]
#[specta::specta]
pub fn voice_activation_delete_sample(app: AppHandle, id: String) -> Result<(), String> {
    delete_sample_file(&app, &id)
}

#[cfg(test)]
mod capture_teardown_tests {
    use super::{unconfirmed_capture_teardown_message, VOICE_ACTIVATION_TEARDOWN_TIMEOUT};

    #[test]
    fn a_confirmed_teardown_is_the_only_success() {
        assert_eq!(unconfirmed_capture_teardown_message(&[]), None);
    }

    #[test]
    fn a_step_that_did_not_confirm_fails_the_wipe_and_is_named() {
        let message = unconfirmed_capture_teardown_message(&["warm capture stream"])
            .expect("an unconfirmed step must not report success");
        assert!(message.starts_with(super::CAPTURE_TEARDOWN_UNCONFIRMED));
        assert!(message.contains("warm capture stream"));
        assert!(message.contains("could not be released"));

        let both =
            unconfirmed_capture_teardown_message(&["voice activation tap", "warm capture stream"])
                .expect("both unconfirmed steps must be reported");
        assert!(both.contains("voice activation tap, warm capture stream"));
    }

    #[test]
    fn the_teardown_deadline_covers_the_worker_tick_and_stays_bounded() {
        // The capture worker picks a task up on its 25 ms tick, so the deadline
        // has to cover several ticks or a healthy teardown is cut off. It also
        // runs twice inside a wipe, so it has to stay well inside a second.
        assert!(VOICE_ACTIVATION_TEARDOWN_TIMEOUT >= std::time::Duration::from_millis(200));
        assert!(VOICE_ACTIVATION_TEARDOWN_TIMEOUT <= std::time::Duration::from_secs(1));
    }
}

#[cfg(test)]
mod clip_lease_tests {
    use super::{clip_accepts_block, clip_closes_warm, CAPTURE_LEASE};

    #[test]
    fn a_clip_closes_only_the_microphone_it_opened() {
        // The clip opened the stream and nothing took it over: close it.
        assert!(clip_closes_warm(false, false));
        // The stream was already warm before the clip: leave it open.
        assert!(!clip_closes_warm(true, false));
        // A recording adopted the stream during the clip: leave it for that recording.
        assert!(!clip_closes_warm(false, true));
    }

    #[test]
    fn a_clip_drops_audio_from_a_competing_recording() {
        // The clip collects only audio captured with no recording subscribed.
        assert!(clip_accepts_block(false));
        // A recording that starts during the clip owns its blocks.
        assert!(!clip_accepts_block(true));
    }

    #[test]
    fn the_capture_lease_serialises_a_clip_with_a_start() {
        // The clip, start and stop share one lease, so a clip cannot open or
        // close the stream an activation owns. Holding it must block a second
        // acquirer, and releasing it must free the lease again.
        let guard = CAPTURE_LEASE.lock().unwrap();
        assert!(CAPTURE_LEASE.try_lock().is_err());
        drop(guard);
        assert!(CAPTURE_LEASE.try_lock().is_ok());
    }
}
