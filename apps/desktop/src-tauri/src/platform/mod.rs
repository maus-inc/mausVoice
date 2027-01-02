use std::sync::Arc;

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum NativeSetupResult {
    Success,
    RequireRestart,
    /// The user dismissed the privilege-elevation prompt (e.g. the polkit
    /// authentication dialog on Linux). Distinct from `Failed` so the UI can
    /// stay quiet instead of reporting an error.
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum NativeSetupStatus {
    Ready,
    NeedsSetup,
    NeedsRestart,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum PasteKeybindSupport {
    Disabled,
    PerApp,
    Global,
}

/// What starting the native overlay did.
///
/// `Started` is not "ready": the sidecar reports readiness through its own
/// handshake, which runs off the event loop. A caller that needs the settled
/// answer asks [`PillSurfaceStatus`] instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverlayStart {
    /// The overlay is running, or is starting and will report readiness itself.
    Started,
    /// The overlay cannot be used on this launch, for the stated reason.
    Unavailable(crate::pill_process::PillFailure),
}

/// What a resume's attempt to restart the native pill did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PillRestart {
    /// A new pill process reported ready and owns the surface the launch chose.
    Restarted,
    /// Nothing to restart, with the reason the step could be skipped.
    Skipped(&'static str),
    /// The attempt ran and the pill is not usable, with the reason.
    Failed(String),
}

/// Which surface renders the recording and assistant pill on this launch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum PillSurface {
    /// The native pill renders the overlay.
    Native,
    /// No native pill. Reviews open in the composer window instead.
    Composer,
}

/// The settled pill surface, with the reason when it is not native.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PillSurfaceStatus {
    pub surface: PillSurface,
    /// Why the native pill is not the surface, when it is not.
    pub reason: Option<String>,
}

pub use crate::errors::PasteTextError;

#[cfg(test)]
mod paste_text_error_tests {
    use super::PasteTextError;

    #[test]
    fn a_typing_attempt_that_typed_nothing_stays_retryable() {
        assert_eq!(
            PasteTextError::from_typing_attempt(0, "blocked".to_string()),
            PasteTextError::NothingDelivered("blocked".to_string())
        );
    }

    #[test]
    fn a_typing_attempt_that_landed_a_prefix_reports_partial_typing() {
        let error = PasteTextError::from_typing_attempt(2, "stopped".to_string());

        assert_eq!(
            error,
            PasteTextError::PartialTyping {
                typed: 2,
                detail: "stopped".to_string()
            }
        );
        assert!(error.to_string().contains("after 2 characters"));
        assert_eq!(error.detail(), "stopped");
    }
}

pub mod common;
pub mod event_dispatch;
pub mod latest_dispatch;
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub mod process_pill;
pub mod recording_ownership;

// Deliberately not `cfg`-gated. The decision the Windows resume watcher makes
// from a `PBT_POWERSETTINGCHANGE` payload is pure data, and no CI job runs
// `cargo test` on Windows, so it lives where it is tested on every platform.
pub mod power_broadcast;

// The recovery episode coordinator. Its coalescing rule, its step sequence and
// its status aggregation are platform-independent and unit-tested everywhere;
// only the effects it drives touch a real listener or device.
pub mod resume;

// HRESULT classification for optional Windows UIA text metadata is pure data,
// so its expected-result tests run on every platform.
pub mod uia_text_field;

pub mod audio_stage;

// The surfacing rule is pure data and is tested on every platform, so it is not
// `cfg`-gated either.
pub mod window_chrome;
pub mod window_surface;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "linux")]
pub use linux::accessibility;
#[cfg(target_os = "linux")]
pub use linux::input;
#[cfg(target_os = "linux")]
pub use linux::monitor;
#[cfg(target_os = "linux")]
pub use linux::permissions;
#[cfg(target_os = "linux")]
pub use linux::position;
#[cfg(target_os = "linux")]
pub use linux::window;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "macos")]
pub use macos::accessibility;
#[cfg(target_os = "macos")]
pub use macos::input;
#[cfg(target_os = "macos")]
pub use macos::monitor;
#[cfg(target_os = "macos")]
pub use macos::permissions;
#[cfg(target_os = "macos")]
pub use macos::position;
#[cfg(target_os = "macos")]
pub use macos::window;

#[cfg(target_os = "windows")]
pub mod windows;
#[cfg(target_os = "windows")]
pub use windows::accessibility;
#[cfg(target_os = "windows")]
pub use windows::input;
#[cfg(target_os = "windows")]
pub use windows::monitor;
#[cfg(target_os = "windows")]
pub use windows::permissions;
#[cfg(target_os = "windows")]
pub use windows::position;
#[cfg(target_os = "windows")]
pub use windows::window;

#[cfg(target_os = "linux")]
pub use linux::compositor;
#[cfg(target_os = "linux")]
pub use linux::init;
#[cfg(target_os = "linux")]
pub use linux::keyboard_language;
#[cfg(target_os = "macos")]
pub use macos::compositor;
#[cfg(target_os = "macos")]
pub use macos::init;
#[cfg(target_os = "macos")]
pub use macos::keyboard_language;
#[cfg(target_os = "windows")]
pub use windows::compositor;
#[cfg(target_os = "windows")]
pub use windows::init;
#[cfg(target_os = "windows")]
pub use windows::keyboard_language;

#[cfg(target_os = "linux")]
pub use linux::get_hotkey_strategy;
#[cfg(target_os = "macos")]
pub use macos::get_hotkey_strategy;
#[cfg(target_os = "windows")]
pub use windows::get_hotkey_strategy;

#[cfg(target_os = "linux")]
pub use linux::supports_app_detection;
#[cfg(target_os = "macos")]
pub use macos::supports_app_detection;
#[cfg(target_os = "windows")]
pub use windows::supports_app_detection;

#[cfg(target_os = "linux")]
pub use linux::supports_paste_keybinds;
#[cfg(target_os = "macos")]
pub use macos::supports_paste_keybinds;
#[cfg(target_os = "windows")]
pub use windows::supports_paste_keybinds;

#[cfg(target_os = "macos")]
pub use macos::overlay;
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub use process_pill as overlay;

#[cfg(target_os = "linux")]
pub use linux::volume;
#[cfg(target_os = "macos")]
pub use macos::volume;
#[cfg(target_os = "windows")]
pub use windows::volume;

pub fn find_pid_by_window_title(title_substring: &str) -> Option<i32> {
    #[cfg(target_os = "windows")]
    {
        windows::window::find_pid_by_window_title(title_substring)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = title_substring;
        None
    }
}

/// Put the dashboard on screen, finishing the surface directly when the
/// platform call reports that the window never got there.
///
/// Every caller that must end with a visible dashboard goes through here. The
/// platform call is the path that raises the window, and it can lose a race
/// with the window manager mapping it, so a failure is followed by the shared
/// tail: unminimize, show, focus, then the same on-screen verdict the platform
/// adapters use. A window the person cannot see is not a state they can act on,
/// so an error from here means both attempts failed and carries both reasons.
pub fn surface_dashboard_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    match window::surface_main_window(window) {
        Ok(()) => Ok(()),
        Err(err) => {
            log::warn!("Platform surface failed ({err}); finishing the surface directly");
            window_surface::finish_surface(window)
                .map_err(|tail| format!("{err}; the direct surface also failed: {tail}"))?;
            // Windows needs one more check, because its platform path treats a
            // minimized window as a failed surface and `IsIconic` reads the live
            // state that the restore above has already changed. Linux reports a
            // flag a later window state event writes, so it cannot prove anything
            // here, and the Linux and macOS tails judge visibility alone.
            #[cfg(target_os = "windows")]
            if window.is_minimized().unwrap_or(false) {
                return Err(format!(
                    "{err}; the direct surface left the window minimized"
                ));
            }
            // The platform path clears the WebView2 keepalive only where it
            // confirmed the window on screen, so this fallback has to do it for
            // the dashboard it just surfaced. The read and the clear go to the
            // main thread together, or a hide landing in between leaves a hidden
            // window with its webview suspended.
            #[cfg(target_os = "windows")]
            if let Err(err) = window::release_webview_keepalive_after_surface(window) {
                log::warn!("could not release the WebView2 keepalive on the main thread: {err}");
            }
            Ok(())
        }
    }
}

pub mod app_info;

pub mod audio;

/// Why a device could not be opened, kept separate from "it is missing".
pub mod mic_usage;

/// What an error from a running capture stream means.
pub mod stream_fault;

pub mod paste_keybind;
pub mod typing_tip;

#[cfg(desktop)]
pub mod keyboard;

pub enum SavedClipboard {
    Text(String),
    Image(arboard::ImageData<'static>),
    Empty,
}

impl SavedClipboard {
    pub fn save(clipboard: &mut arboard::Clipboard) -> Self {
        if let Ok(text) = clipboard.get_text() {
            return Self::Text(text);
        }
        if let Ok(image) = clipboard.get_image() {
            return Self::Image(image);
        }
        Self::Empty
    }

    /// Put the saved contents back, keeping them readable afterwards.
    ///
    /// arboard's platform notes state that on X11 and Wayland the content is
    /// hosted by the process that last set it, so an instance dropped at the end
    /// of this call takes the restored content with it. That is why the restore
    /// hands the instance to the process-wide hold rather than letting it fall
    /// out of scope.
    pub fn restore(self) {
        if matches!(self, Self::Empty) {
            return;
        }
        let Ok(mut clipboard) = arboard::Clipboard::new() else {
            return;
        };
        let restored = match self {
            Self::Text(text) => clipboard.set_text(text),
            Self::Image(image) => clipboard.set_image(image),
            Self::Empty => return,
        };
        if restored.is_err() {
            return;
        }
        hold_clipboard(clipboard);
    }
}

/// A slot that holds at most one value and hands back the one it displaced.
///
/// X11 and Wayland give clipboard content to a single owning process, so the
/// rule this enforces is the platform's own. It is generic and free of any
/// clipboard call so the rule can be tested without a display. Only Linux and
/// the tests use it, because everywhere else the operating system owns the
/// content once it is set.
#[cfg(any(target_os = "linux", test))]
pub struct SingleOwnerSlot<T>(std::sync::Mutex<Option<T>>);

#[cfg(any(target_os = "linux", test))]
impl<T> SingleOwnerSlot<T> {
    pub const fn new() -> Self {
        Self(std::sync::Mutex::new(None))
    }

    /// Take `value` as the held one, returning whatever it displaced.
    pub fn hold(&self, value: T) -> Option<T> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace(value)
    }

    /// Give up the held value and hand it back.
    pub fn release(&self) -> Option<T> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }

    pub fn is_held(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }
}

#[cfg(any(target_os = "linux", test))]
impl<T> Default for SingleOwnerSlot<T> {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "linux")]
static CLIPBOARD_HOLD: SingleOwnerSlot<arboard::Clipboard> = SingleOwnerSlot::new();

/// Keep `clipboard` as the content this process hosts.
///
/// A no-op off Linux, where the operating system owns the content once it is
/// set and the instance can be dropped immediately.
pub fn hold_clipboard(clipboard: arboard::Clipboard) {
    #[cfg(target_os = "linux")]
    {
        CLIPBOARD_HOLD.hold(clipboard);
    }
    #[cfg(not(target_os = "linux"))]
    drop(clipboard);
}

/// Stop hosting the held content, so a restore can take over the slot.
pub fn release_clipboard_hold() {
    #[cfg(target_os = "linux")]
    {
        CLIPBOARD_HOLD.release();
    }
}

/// The clipboard value a paste burst restores, shared by every platform.
///
/// Each paste path saved whatever the clipboard held when it started and put it
/// back 800 ms later, from its own thread. Two pastes inside that window lost
/// the user's clipboard: the second paste saved the first paste's text, so the
/// first thread put the original back too early and the second thread then put
/// the first paste's text back after it. The clipboard ended up holding text
/// nobody had copied.
///
/// A burst now shares one saved value and one generation. The first paste to
/// start saves the clipboard; later pastes reuse that saved value and take a
/// newer generation, and only the newest generation may restore. The value that
/// goes back is what the clipboard held before the burst began.
pub struct ClipboardRestoreSlot {
    inner: std::sync::Mutex<ClipboardRestoreState>,
}

#[derive(Default)]
struct ClipboardRestoreState {
    generation: u64,
    saved: Option<SavedClipboard>,
}

impl ClipboardRestoreSlot {
    pub const fn new() -> Self {
        Self {
            inner: std::sync::Mutex::new(ClipboardRestoreState {
                generation: 0,
                saved: None,
            }),
        }
    }

    /// Join the current burst, or start one, and return this paste's generation.
    ///
    /// `read_current` runs only when no restore is pending, so a paste inside a
    /// burst never records paste text as the value to restore.
    pub fn begin(&self, read_current: impl FnOnce() -> SavedClipboard) -> u64 {
        let mut state = self.lock();
        let saved = state.saved.take().unwrap_or_else(read_current);
        state.generation += 1;
        state.saved = Some(saved);
        state.generation
    }

    /// Take the saved value when this paste is still the newest in its burst.
    pub fn take_if_current(&self, generation: u64) -> Option<SavedClipboard> {
        let mut state = self.lock();
        if state.generation != generation {
            return None;
        }
        state.saved.take()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ClipboardRestoreState> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Default for ClipboardRestoreSlot {
    fn default() -> Self {
        Self::new()
    }
}

pub static CLIPBOARD_RESTORE: ClipboardRestoreSlot = ClipboardRestoreSlot::new();

#[cfg(test)]
mod clipboard_restore_slot_tests {
    use super::{ClipboardRestoreSlot, SavedClipboard};

    fn text(value: &str) -> SavedClipboard {
        SavedClipboard::Text(value.to_string())
    }

    fn saved(slot: &ClipboardRestoreSlot, generation: u64) -> Option<String> {
        match slot.take_if_current(generation) {
            Some(SavedClipboard::Text(value)) => Some(value),
            Some(_) => panic!("expected text"),
            None => None,
        }
    }

    #[test]
    fn a_paste_inside_a_burst_keeps_the_value_saved_before_it() {
        let slot = ClipboardRestoreSlot::new();
        let first = slot.begin(|| text("original"));
        let second = slot.begin(|| text("first paste"));
        assert_ne!(first, second);
        assert_eq!(
            saved(&slot, first),
            None,
            "the superseded paste restores nothing"
        );
        assert_eq!(saved(&slot, second), Some("original".to_string()));
    }

    #[test]
    fn the_newest_paste_restores_once() {
        let slot = ClipboardRestoreSlot::new();
        let generation = slot.begin(|| text("original"));
        assert_eq!(saved(&slot, generation), Some("original".to_string()));
        assert_eq!(saved(&slot, generation), None);
    }

    #[test]
    fn a_finished_burst_starts_a_fresh_one() {
        let slot = ClipboardRestoreSlot::new();
        let first = slot.begin(|| text("original"));
        assert_eq!(saved(&slot, first), Some("original".to_string()));
        let second = slot.begin(|| text("copied since"));
        assert_eq!(saved(&slot, second), Some("copied since".to_string()));
        assert_ne!(first, second);
    }

    #[test]
    fn an_unknown_generation_never_restores() {
        let slot = ClipboardRestoreSlot::new();
        let generation = slot.begin(|| text("original"));
        assert_eq!(saved(&slot, generation + 1), None);
        assert_eq!(saved(&slot, generation), Some("original".to_string()));
    }
}

#[cfg(test)]
mod single_owner_slot_tests {
    use super::SingleOwnerSlot;

    #[test]
    fn a_second_hold_displaces_the_first() {
        let slot = SingleOwnerSlot::new();
        assert_eq!(slot.hold("first"), None);
        assert_eq!(slot.hold("second"), Some("first"));
        assert!(slot.is_held());
    }

    #[test]
    fn a_release_hands_the_value_back_once() {
        let slot = SingleOwnerSlot::new();
        slot.hold("held");
        assert_eq!(slot.release(), Some("held"));
        assert!(!slot.is_held());
        assert_eq!(slot.release(), None);
    }

    #[test]
    fn concurrent_holds_leave_exactly_one_owner() {
        let slot = SingleOwnerSlot::new();
        std::thread::scope(|scope| {
            for index in 0..8 {
                let slot = &slot;
                scope.spawn(move || slot.hold(index));
            }
        });
        assert!(slot.is_held());
        assert!(slot.release().is_some());
        assert!(!slot.is_held());
    }
}

pub type LevelCallback = Arc<dyn Fn(Vec<f32>) + Send + Sync>;
/// Maximum PCM batch accepted by the live-audio event dispatcher.
pub(crate) const MAX_CHUNK_EVENT_SAMPLES: usize = 256 * 1024;

/// Receives a batch of samples plus the absolute index of the batch's first
/// sample in the recording, so consumers can place audio on an absolute
/// timeline instead of assuming every batch is contiguous.
pub type ChunkCallback = Arc<dyn Fn(Vec<f32>, u64) + Send + Sync>;

/// A native consumer of captured audio, called on the capture thread with the
/// block, the absolute index of its first sample, and the sample rate the block
/// was captured at.
///
/// Voice activation uses this to feed a recognition worker without routing idle
/// microphone audio through React or Tauri events. It runs on the audio thread,
/// so an implementation must only hand the block to a bounded queue and must not
/// block, allocate heavily, or run inference.
///
/// One block handed to a native tap. Carries the sink's generation and whether a
/// recording was subscribed when the block was captured, so a consumer can tell a
/// rebuilt device apart from a continuous stream, and can exclude audio that
/// belonged to a recording. The rate travels with every block because the capture
/// device can be reopened under a long-lived tap.
pub struct AudioTapBlock<'a> {
    /// The delivered samples.
    pub samples: &'a [f32],
    /// Absolute index of the first sample on the sink's timeline.
    pub offset: u64,
    /// The sink's capture rate.
    pub rate: u32,
    /// The sink's generation, bumped each time the sink is rebuilt.
    pub generation: u64,
    /// True when a recording was subscribed when this block was captured.
    pub recording: bool,
}

pub type AudioTap = Arc<dyn Fn(&AudioTapBlock<'_>) + Send + Sync>;

/// What a resume had to do to the held capture stream.
///
/// A resume is not the same question as "is the microphone ready". The stream
/// may be perfectly healthy (a display-only wake, or a machine whose audio
/// endpoint survived), and tearing it down would be the failure this enum
/// exists to avoid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AudioRecovery {
    /// A stream is held and its device is still valid. Nothing was done.
    Healthy,
    /// A stream was held, its device had been invalidated, and it was rebuilt on
    /// the same preferred device.
    Reopened { reason: &'static str },
    /// A stream was held and had to be retired, and no replacement is held now.
    /// Either the current hold policy does not ask for one, or another owner
    /// retired it first. The next press opens a device.
    Released { reason: &'static str },
    /// A replacement stream was opened and then stayed silent, so it was closed
    /// again. Nothing is held and the microphone never proved itself, which is a
    /// failure rather than a release.
    Silent { reason: &'static str },
    /// No stream is held, so there is nothing to recover.
    Idle,
    /// A recording owns the device. Its own finalization decides what happens
    /// next, so a resume must not touch it.
    Recording,
    /// The held stream had to be rebuilt and could not be. The microphone is not
    /// usable and the caller must not report it as ready.
    Unavailable { reason: String },
}

/// The pre-warm surface: holding a capture device open between dictations.
///
/// Separate from [`Recorder`] rather than folded into it, because recording and
/// holding are different lifetimes. A recorder is asked to capture and then to
/// stop; this asks for a device to be opened and left open. Folding them would
/// put "open without recording" on every recorder implementation, including any
/// that cannot express it, and every recorder would have to answer for a policy
/// it does not implement.
pub trait WarmCapture: Send + Sync {
    /// Applies a warm request in one worker task, including promotion to a hold.
    fn configure_warm(
        &self,
        preroll: std::time::Duration,
        linger_ms: Option<u64>,
        hold: bool,
        preferred: Option<String>,
    ) -> Result<(), String>;

    /// Opens a capture device and holds it, without recording.
    ///
    /// `preroll` is how much audio from before a press to keep.
    fn warm_open(&self, preroll: std::time::Duration) -> Result<(), String>;

    /// Changes how much pre-press audio is kept, resizing a held ring rather
    /// than reopening the device.
    fn set_preroll(&self, preroll: std::time::Duration);

    /// Resolves the device a press would use, without opening it.
    fn prepare(&self, preferred: Option<&str>) -> Result<String, String>;

    /// Tells the warm path which device the user prefers, before it opens one.
    ///
    /// A hold opens a device without a press, so it cannot inherit the
    /// preference the way a press does: `start_recording` passes it in and the
    /// stream it opens is the preferred device. Without this, a hold opened the
    /// automatic device and the first press then replaced it, paying exactly the
    /// cold open the hold exists to avoid.
    fn set_preferred_device(&self, preferred: Option<String>);

    /// Reopens the held stream if a better device appeared.
    ///
    /// A stream is bound to the device it was built on, so it cannot follow a
    /// headset being plugged in; the only way to use the new device is to close
    /// and reopen.
    fn refresh_device(&self) {}

    /// Puts the held stream back after the machine resumed from sleep.
    ///
    /// A Windows audio endpoint that was invalidated across a suspend reports
    /// `AUDCLNT_E_DEVICE_INVALIDATED` on the stream the app already holds, and
    /// the stream cannot be repaired: the endpoint has to be released and
    /// reopened. Unlike [`Self::refresh_device`] this keeps the device the user
    /// chose; it reopens what was held, it does not look for a better one.
    fn recover_after_resume(&self) -> AudioRecovery {
        AudioRecovery::Idle
    }

    /// Keeps the stream that is already open until it is closed.
    ///
    /// Separate from `set_linger` because a linger of zero closes a stream. A
    /// caller that has just opened one, or has just been handed one by a stop,
    /// needs to keep it without passing through the value that would close it.
    fn promote_to_hold(&self) {}

    /// Closes the held stream and stops holding it, leaving the post-recording
    /// window alone.
    ///
    /// Distinct from setting the window to zero: this is the app releasing the
    /// device for its own reasons, and the window is a preference the user chose.
    /// Conflating them turned the window off whenever anything released the
    /// microphone.
    fn release_hold(&self);

    /// Closes the held stream.
    fn warm_close(&self);

    /// Whether a stream is held right now *and usable*, which is what "ready"
    /// means to the user and what the dialog reports.
    ///
    /// Deliberately not the same question as [`Self::has_held_stream`]: a stream
    /// that opened and delivered nothing is held but not ready. Use this one for
    /// anything the user reads, and `has_held_stream` for anything that has to
    /// release the device.
    fn is_ready(&self) -> bool;

    /// The capture rate of the held stream, if one is open.
    ///
    /// The voice activation worker resamples from this rate to 16 kHz, so a
    /// wrong value would pitch-shift every phrase it recognises. A held stream
    /// is already running, so its rate is the one a press will record at, and
    /// it is the correct source before any recording has started.
    fn warm_sample_rate(&self) -> Option<u32> {
        None
    }

    /// Whether a stream is held right now, usable or not.
    ///
    /// This is the structural question, and the exit path is why it exists: a
    /// held stream keeps the OS microphone indicator lit whether or not it can
    /// serve a press, so releasing it at exit must not ask `is_ready`, which
    /// answers `false` for exactly the broken stream that most needs closing.
    fn has_held_stream(&self) -> bool {
        self.is_ready()
    }

    /// Sets the hold policy, in milliseconds: 0 closes at stop, a finite value
    /// is a window, and `u64::MAX` holds until closed.
    fn set_linger(&self, linger_ms: u64);

    /// Applies a policy snapshot only if the policy generation is unchanged.
    ///
    /// A stop captures the generation alongside the persisted preference so a
    /// newer `set_microphone_linger` that lands between the read and the
    /// worker application cannot be overwritten by the stale snapshot.
    fn set_linger_if_current(&self, linger_ms: u64, _expected_generation: u64) {
        self.set_linger(linger_ms);
    }

    /// The current policy generation, as last bumped by a policy change.
    ///
    /// A stop reads this alongside the persisted preference to detect a newer
    /// `set_microphone_linger` that landed after the read.
    fn linger_policy_generation(&self) -> u64 {
        0
    }

    /// Installs or clears the native voice-activation tap.
    ///
    /// The tap is applied to the live stream, and to every stream this manager
    /// builds afterwards, so a rebuilt device does not silently stop feeding
    /// recognition. `None` removes it and releases the worker.
    fn set_audio_tap(&self, _tap: Option<AudioTap>) {}

    /// Installs the tap, waiting at most `timeout` for the capture worker to
    /// confirm. A start that cannot attach must fail within its deadline rather
    /// than hold the service lock behind a wedged device operation, so the
    /// failure comes back as an error the caller reports.
    fn install_audio_tap(&self, tap: AudioTap, timeout: std::time::Duration) -> Result<(), String> {
        let _ = timeout;
        self.set_audio_tap(Some(tap));
        Ok(())
    }

    /// Removes the tap, waiting at most `timeout` for the capture worker to
    /// confirm. A wedged device operation must not block a caller that has to
    /// finish anyway, such as a local-data wipe, so the failure comes back as an
    /// error the caller can report instead of waiting it out.
    fn detach_audio_tap(&self, timeout: std::time::Duration) -> Result<(), String> {
        let _ = timeout;
        self.set_audio_tap(None);
        Ok(())
    }

    /// Drops any unused wake seed and closes the held stream, waiting at most
    /// `timeout` for the capture worker to confirm.
    fn finish_capture_teardown(&self, timeout: std::time::Duration) -> Result<(), String> {
        let _ = timeout;
        self.clear_wake_seed();
        self.warm_close();
        Ok(())
    }

    /// Drop a wake seed that will never be used.
    fn clear_wake_seed(&self) {}

    /// One readable line of policy and last-start state.
    fn status_line(&self) -> String;

    /// The stage timing of the most recent capture start, oldest first.
    fn last_startup(&self) -> Option<Vec<(String, u64)>> {
        None
    }
}

/// What the capture layer knows about the stream the activation tap is on.
///
/// A voice worker that stops receiving blocks has to decide whether the
/// microphone died or the device simply went quiet. The host reports a fatal
/// stream error through cpal's error callback, and a dropped stream removes the
/// object, so those two cases are distinguishable from an open stream that has
/// no audio to deliver.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CaptureHealth {
    /// The stream object is open and the host has not reported a fault.
    Live,
    /// The stream is open and the host has reported nothing, but it has
    /// delivered audio and then gone silent past the staleness window. A
    /// running input stream delivers blocks continuously, so this is a stalled
    /// stream rather than a quiet room.
    Stalled,
    /// The host reported an error that ended the stream.
    Faulted(String),
    /// No stream is open, so nothing can deliver audio.
    Absent,
    /// The capture layer could not answer in time, so nothing proves it is
    /// delivering.
    Unknown,
}

pub trait Recorder: Send + Sync {
    fn start(
        &self,
        level_callback: Option<LevelCallback>,
        chunk_callback: Option<ChunkCallback>,
    ) -> Result<(), Box<dyn std::error::Error>>;
    /// Start a recording, dropping samples before `keep_from_sample`, an offset
    /// in capture-rate samples on the sink's native stream timeline (not the
    /// 16 kHz recognition timeline).
    ///
    /// A pending wake seed is drained here. A warm adoption keeps only a
    /// same-generation seed, because a different generation means the stream was
    /// replaced under it. A cold reopen may resample a seed from an earlier
    /// generation, since it is the speech between the wake phrase and the device
    /// open.
    fn start_with_trim(
        &self,
        level_callback: Option<LevelCallback>,
        chunk_callback: Option<ChunkCallback>,
        _keep_from_sample: Option<u64>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.start(level_callback, chunk_callback)
    }
    fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>>;
    /// A successful result must contain a sealed buffer. Implementations may
    /// return an explicitly failed capture while physical release is pending.
    fn stop_for_handoff(
        &self,
    ) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
        let result = self.stop();
        if self.is_recording() {
            return Err("Recording is still active after stop".into());
        }
        result
    }
    /// Seal a normal recording using the persisted hold policy, not a webview's cache.
    fn stop_for_handoff_with_linger(
        &self,
        _linger: std::time::Duration,
    ) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
        self.stop_for_handoff()
    }
    fn pause(&self) -> Result<(), Box<dyn std::error::Error>>;
    fn resume(&self) -> Result<(), Box<dyn std::error::Error>>;
    fn set_preferred_input_device(&self, _name: Option<String>) {}
    fn clear_device_cache(&self) {}
    fn current_sample_rate(&self) -> Option<u32> {
        None
    }
    fn is_recording(&self) -> bool;
    /// Whether a start has been accepted and the recording is running at a
    /// known rate, as opposed to a device that is still opening.
    ///
    /// `is_recording` is deliberately conservative and stays true while the
    /// device opens, so it cannot confirm that a take exists. The voice worker
    /// uses this to decide when a wake has become a real recording. Release and
    /// shutdown decisions keep using `is_recording`, because they must also
    /// cover a start that never completed.
    fn is_take_confirmed(&self) -> bool {
        self.current_sample_rate().is_some()
    }
    /// The wake boundary this take was started from, or `None` for a manual
    /// take. The voice worker uses it to bind a deferred stop to its take.
    fn wake_origin(&self) -> Option<u64> {
        None
    }
    /// Provide audio captured after the wake phrase but before the recorder
    /// starts, on the capture timeline at `sample_rate`. `generation` identifies
    /// the sink the samples came from. The next `start_with_trim` drains it.
    ///
    /// Two rules govern the drain. A warm-sink adoption rejects a seed from
    /// another generation, because the stream was replaced under it. A cold
    /// reopen consumes a seed across generations, resampling it to the rate the
    /// new sink opened at. Changing generation alone therefore does not
    /// invalidate a pending cold seed.
    fn set_wake_seed(&self, _origin: u64, _sample_rate: u32, _generation: u64, _samples: Vec<f32>) {
    }
    /// What the capture layer knows about the stream the activation tap is on.
    ///
    /// The voice worker asks this before it treats a quiet stream as a dead
    /// one. Implementations that cannot answer return `Unknown`, which the
    /// worker treats as a stop, so a silent implementation never hides a
    /// microphone that went away.
    fn capture_health(&self) -> CaptureHealth {
        CaptureHealth::Unknown
    }
    /// How many times resume recovery has proven the microphone works again.
    ///
    /// The voice worker reports the microphone unavailable when a quiet stream
    /// stops delivering, and nothing in that verdict distinguishes a device that
    /// went away from one the machine lost across a suspend. A resume that
    /// reopens or confirms the held stream is the evidence that voids it, so the
    /// worker re-arms on a change instead of waiting for the user.
    fn capture_recovery_generation(&self) -> u64 {
        0
    }
    /// Drop a wake seed that will never be used.
    fn clear_wake_seed(&self) {}
}
