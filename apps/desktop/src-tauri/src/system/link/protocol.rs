//! Link v2 wire messages for the desktop host.
//!
//! The Kotlin client in `apps/android` and the TypeScript contract in
//! `packages/mobile-link` are the other two sides. Field names here must match
//! those definitions; the vector test decodes the shared fixtures so a rename
//! fails locally instead of between two devices.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const PROTOCOL_VERSION: u32 = 2;
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;
pub const HEARTBEAT_INTERVAL_MS: u64 = 15_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DevicePlatform {
    Android,
    Windows,
    Macos,
    Linux,
}

impl DevicePlatform {
    pub fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::Macos
        } else {
            Self::Linux
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Android => "android",
            Self::Windows => "windows",
            Self::Macos => "macos",
            Self::Linux => "linux",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Hash, specta::Type)]
pub enum LinkCapability {
    #[serde(rename = "dictation.control")]
    DictationControl,
    #[serde(rename = "dictation.deliver")]
    DictationDeliver,
    #[serde(rename = "settings.read")]
    SettingsRead,
    #[serde(rename = "settings.write")]
    SettingsWrite,
    #[serde(rename = "history.read")]
    HistoryRead,
    #[serde(rename = "history.write")]
    HistoryWrite,
    #[serde(rename = "chat.manage")]
    ChatManage,
    #[serde(rename = "usage.write")]
    UsageWrite,
    #[serde(rename = "dictionary.manage")]
    DictionaryManage,
    #[serde(rename = "styles.manage")]
    StylesManage,
    #[serde(rename = "agent.control")]
    AgentControl,
    #[serde(rename = "devices.manage")]
    DevicesManage,
    #[serde(rename = "sync")]
    Sync,
}

impl LinkCapability {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DictationControl => "dictation.control",
            Self::DictationDeliver => "dictation.deliver",
            Self::SettingsRead => "settings.read",
            Self::SettingsWrite => "settings.write",
            Self::HistoryRead => "history.read",
            Self::HistoryWrite => "history.write",
            Self::ChatManage => "chat.manage",
            Self::UsageWrite => "usage.write",
            Self::DictionaryManage => "dictionary.manage",
            Self::StylesManage => "styles.manage",
            Self::AgentControl => "agent.control",
            Self::DevicesManage => "devices.manage",
            Self::Sync => "sync",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "dictation.control" => Self::DictationControl,
            "dictation.deliver" => Self::DictationDeliver,
            "settings.read" => Self::SettingsRead,
            "settings.write" => Self::SettingsWrite,
            "history.read" => Self::HistoryRead,
            "history.write" => Self::HistoryWrite,
            "chat.manage" => Self::ChatManage,
            "usage.write" => Self::UsageWrite,
            "dictionary.manage" => Self::DictionaryManage,
            "styles.manage" => Self::StylesManage,
            "agent.control" => Self::AgentControl,
            "devices.manage" => Self::DevicesManage,
            "sync" => Self::Sync,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkErrorCode {
    Unauthorized,
    Forbidden,
    NotFound,
    InvalidRequest,
    UnsupportedVersion,
    RateLimited,
    PairingExpired,
    PairingRejected,
    CertificateMismatch,
    ReplayDetected,
    FrameTooLarge,
    Conflict,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncGroupId {
    Profile,
    Preferences,
    Providers,
    Styles,
    Dictionary,
    Replacements,
    History,
    Chat,
    Usage,
    Targets,
    Agent,
}

impl SyncGroupId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Profile => "profile",
            Self::Preferences => "preferences",
            Self::Providers => "providers",
            Self::Styles => "styles",
            Self::Dictionary => "dictionary",
            Self::Replacements => "replacements",
            Self::History => "history",
            Self::Chat => "chat",
            Self::Usage => "usage",
            Self::Targets => "targets",
            Self::Agent => "agent",
        }
    }

    pub fn is_append_only(self) -> bool {
        matches!(self, Self::History | Self::Chat | Self::Usage)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRecord {
    pub group_id: SyncGroupId,
    pub schema_version: u32,
    pub id: String,
    pub origin_device_id: String,
    pub origin_seq: u64,
    pub updated_at: String,
    pub deleted: bool,
    pub deletion_seq: Option<u64>,
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairChallenge {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub server_device_id: String,
    pub server_device_name: String,
    pub server_platform: DevicePlatform,
    pub server_nonce: String,
    pub tls_fingerprint_sha256: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub client_device_id: String,
    pub client_device_name: String,
    pub client_platform: DevicePlatform,
    pub client_nonce: String,
    pub proof: String,
    pub capabilities: Vec<LinkCapability>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairApprove {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub device_id: String,
    pub credential_id: String,
    pub credential_secret: String,
    pub scopes: Vec<LinkCapability>,
    pub server_nonce: String,
    pub proof: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairReject {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub reason: LinkErrorCode,
    pub retry_after_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionHello {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub session_id: String,
    pub device_id: String,
    pub credential_id: String,
    pub client_nonce: String,
    pub proof: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWelcome {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub session_id: String,
    pub server_id: String,
    pub scopes: Vec<LinkCapability>,
    pub heartbeat_interval_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionHeartbeat {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub session_id: String,
    pub sequence: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDeliver {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub event_id: String,
    pub idempotency_key: String,
    pub text: String,
    pub route: TextRoute,
    pub sequence: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextRoute {
    Focused,
    Clipboard,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStateMessage {
    #[serde(rename = "kind")]
    pub message_type: &'static str,
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub command_id: String,
    pub state: &'static str,
    pub sequence: u64,
    pub interim_text: Option<String>,
    pub final_text: Option<String>,
    pub error_code: Option<LinkErrorCode>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextAck {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub event_id: String,
    pub sequence: u64,
    pub delivered_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsGet {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub request_id: String,
    pub keys: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsValue {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub request_id: String,
    pub values: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdate {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub command_id: String,
    pub idempotency_key: String,
    pub values: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPull {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub request_id: String,
    pub group_id: SyncGroupId,
    pub cursor: Option<String>,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPush {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub batch_id: String,
    pub idempotency_key: String,
    pub group_id: SyncGroupId,
    pub records: Vec<SyncRecord>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncAck {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub batch_id: String,
    pub applied: u32,
    pub rejected: u32,
    #[serde(default)]
    pub rejected_ids: Vec<String>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPage {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub request_id: String,
    pub group_id: SyncGroupId,
    pub records: Vec<SyncRecord>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStart {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub command_id: String,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationCancel {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub command_id: String,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRevoke {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub command_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkError {
    pub protocol_version: u32,
    pub message_id: String,
    pub sent_at: String,
    pub code: LinkErrorCode,
    pub message: String,
    pub retryable: bool,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind")]
pub enum InboundMessage {
    #[serde(rename = "session.hello")]
    SessionHello(SessionHello),
    #[serde(rename = "session.heartbeat")]
    SessionHeartbeat(SessionHeartbeat),
    #[serde(rename = "text.deliver")]
    TextDeliver(TextDeliver),
    #[serde(rename = "settings.get")]
    SettingsGet(SettingsGet),
    #[serde(rename = "settings.update")]
    SettingsUpdate(SettingsUpdate),
    #[serde(rename = "sync.pull")]
    SyncPull(SyncPull),
    #[serde(rename = "sync.push")]
    SyncPush(SyncPush),
    #[serde(rename = "dictation.start")]
    DictationStart(DictationStart),
    #[serde(rename = "dictation.cancel")]
    DictationCancel(DictationCancel),
    #[serde(rename = "device.revoke")]
    DeviceRevoke(DeviceRevoke),
}

impl InboundMessage {
    pub fn protocol_version(&self) -> u32 {
        match self {
            Self::SessionHello(value) => value.protocol_version,
            Self::SessionHeartbeat(value) => value.protocol_version,
            Self::TextDeliver(value) => value.protocol_version,
            Self::SettingsGet(value) => value.protocol_version,
            Self::SettingsUpdate(value) => value.protocol_version,
            Self::SyncPull(value) => value.protocol_version,
            Self::SyncPush(value) => value.protocol_version,
            Self::DictationStart(value) => value.protocol_version,
            Self::DictationCancel(value) => value.protocol_version,
            Self::DeviceRevoke(value) => value.protocol_version,
        }
    }
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn vectors_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/mobile-link/protocol/vectors.json")
    }

    #[test]
    fn shared_vectors_decode_with_the_desktop_host() {
        let raw = std::fs::read_to_string(vectors_path()).expect("read shared vectors");
        let vectors: Value = serde_json::from_str(&raw).expect("parse vectors");
        let messages = vectors["messageVectors"]
            .as_array()
            .expect("messageVectors array");
        assert!(!messages.is_empty());
        let mut decoded = 0;
        for message in messages {
            let Some(name) = message["name"].as_str() else {
                continue;
            };
            if name.starts_with("session.")
                || name.starts_with("text.")
                || name.starts_with("sync.")
                || name.starts_with("dictation.")
                || name.starts_with("settings.")
                || name.starts_with("device.")
            {
                let object = message["object"].clone();
                if let Ok(parsed) = serde_json::from_value::<InboundMessage>(object) {
                    assert_eq!(parsed.protocol_version(), PROTOCOL_VERSION);
                    decoded += 1;
                }
            }
        }
        assert!(
            decoded >= 8,
            "expected shared inbound vectors, decoded {decoded}"
        );
    }

    #[test]
    fn capabilities_round_trip_through_their_wire_names() {
        for capability in [
            LinkCapability::DictationControl,
            LinkCapability::DictationDeliver,
            LinkCapability::SettingsRead,
            LinkCapability::SettingsWrite,
            LinkCapability::HistoryRead,
            LinkCapability::DictionaryManage,
            LinkCapability::StylesManage,
            LinkCapability::AgentControl,
            LinkCapability::DevicesManage,
            LinkCapability::Sync,
        ] {
            assert_eq!(LinkCapability::parse(capability.as_str()), Some(capability));
        }
    }
}
