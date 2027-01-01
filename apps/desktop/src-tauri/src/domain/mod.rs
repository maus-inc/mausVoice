pub mod api_key;
pub mod app_target;
pub mod chat_message;
pub mod conversation;
pub mod daily_word_activity;
pub mod hotkey;
pub mod keyboard;
pub mod lifecycle;
pub mod monitor;
pub mod overlay;
pub mod paired_remote_device;
pub mod permissions;
pub mod preferences;
pub mod recording;
pub mod term;
pub mod tone;
pub mod transcription;
pub mod updater;
pub mod user;

pub use api_key::{
    normalize_custom_streaming_config, validate_custom_streaming_config_size, ApiKey,
    ApiKeyCreateRequest, ApiKeyCredentialIssue, ApiKeyCredentialStatus, ApiKeyUpdateRequest,
    ApiKeyView,
};
pub use app_target::{AppTarget, EVT_REGISTER_CURRENT_APP};
pub use chat_message::ChatMessage;
pub use conversation::Conversation;
pub use daily_word_activity::DailyWordActivity;
pub use hotkey::{CompositorBinding, Hotkey};
pub use keyboard::{
    KeyboardListenerHealthPayload, KeysHeldPayload, EVT_DESKTOP_RESUME,
    EVT_KEYBOARD_LISTENER_HEALTH, EVT_KEYS_HELD,
};
pub use lifecycle::{DesktopRecoveryPayload, DesktopRecoveryStep, EVT_DESKTOP_RECOVERY};
pub use monitor::{MonitorAtCursor, OverlayAnchor, ScreenVisibleArea};
pub use overlay::{OverlayPhase, OverlayPhasePayload, PillWindowSize, EVT_OVERLAY_PHASE};
pub use paired_remote_device::PairedRemoteDevice;
pub use permissions::{PermissionKind, PermissionState, PermissionStatus};
pub use preferences::{
    normalize_pill_loading_indicator, UserPreferences, PILL_LOADING_INDICATOR_VALUES,
};
pub use recording::{
    AudioChunkPayload, RecordedAudio, RecordingLevelPayload, RecordingMetrics, RecordingResult,
    EVT_AUDIO_CHUNK, EVT_REC_LEVEL,
};
pub use term::Term;
pub use tone::Tone;
pub use transcription::{Transcription, TranscriptionAudioSnapshot};
pub use updater::{UpdaterDownloadOutcome, UpdaterDownloadProgress, EVT_UPDATER_DOWNLOAD};
pub use user::User;
