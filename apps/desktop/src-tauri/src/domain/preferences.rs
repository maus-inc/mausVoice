use serde::{Deserialize, Serialize};

pub const DEFAULT_DICTATION_LIMIT_MINUTES: i64 = 5;

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferences {
    pub user_id: String,
    #[serde(default)]
    pub transcription_mode: Option<String>,
    #[serde(default)]
    pub transcription_api_key_id: Option<String>,
    #[serde(default)]
    pub transcription_device: Option<String>,
    #[serde(default)]
    pub transcription_model_size: Option<String>,
    #[serde(default)]
    pub post_processing_mode: Option<String>,
    /// JSON object of tone id -> local style profile overrides. NULL keeps the
    /// built-in profile for every style.
    #[serde(default)]
    pub local_style_profiles: Option<String>,
    #[serde(default)]
    pub post_processing_api_key_id: Option<String>,
    #[serde(default)]
    pub post_processing_ollama_url: Option<String>,
    #[serde(default)]
    pub post_processing_ollama_model: Option<String>,
    #[serde(default)]
    pub agent_mode: Option<String>,
    #[serde(default)]
    pub agent_mode_api_key_id: Option<String>,
    #[serde(default)]
    pub openclaw_gateway_url: Option<String>,
    #[serde(default)]
    pub openclaw_token: Option<String>,
    #[serde(default)]
    pub active_tone_id: Option<String>,
    #[serde(default)]
    pub got_started_at: Option<i64>,
    #[serde(default)]
    pub gpu_enumeration_enabled: bool,
    #[serde(default)]
    pub paste_keybind: Option<String>,
    #[serde(default)]
    pub last_seen_feature: Option<String>,
    #[serde(default)]
    pub language_switch_enabled: bool,
    #[serde(default)]
    pub secondary_dictation_language: Option<String>,
    #[serde(default)]
    pub active_dictation_language: Option<String>,
    #[serde(default)]
    pub additional_dictation_languages: Option<Vec<String>>,
    #[serde(default)]
    pub preferred_microphone: Option<String>,
    #[serde(default)]
    pub ignore_update_dialog: bool,
    #[serde(default)]
    pub incognito_mode_enabled: bool,
    #[serde(default)]
    pub incognito_mode_include_in_stats: bool,
    #[serde(default = "default_preserve_audio_on_failure")]
    pub preserve_audio_on_failure: bool,
    #[serde(default = "default_dictation_limit_minutes")]
    pub dictation_limit_minutes: i64,
    #[serde(default = "default_dictation_pill_visibility")]
    pub dictation_pill_visibility: String,
    #[serde(default)]
    pub use_new_backend: bool,
    #[serde(default)]
    pub realtime_output_enabled: bool,
    #[serde(default)]
    pub remote_output_enabled: bool,
    #[serde(default)]
    pub remote_target_device_id: Option<String>,
    #[serde(default)]
    pub remote_receiver_port: Option<i64>,
    #[serde(default)]
    pub remote_receiver_auto_start: bool,
    #[serde(default = "default_dictation_audio_dim")]
    pub dictation_audio_dim: f64,
    #[serde(default)]
    pub menu_bar_icon_hidden: bool,
    #[serde(default)]
    pub insertion_method: Option<String>,
    #[serde(default)]
    pub typing_speed_ms: Option<i64>,
    /// Which monitor "Reset Pill Position" re-homes the pill onto:
    /// "current" (the monitor the pill lives on) or "cursor".
    #[serde(default = "default_pill_reset_monitor_strategy")]
    pub pill_reset_monitor_strategy: String,
    /// Request admin elevation (UAC) on every startup. Windows-only; off by
    /// default so existing behavior is unchanged.
    #[serde(default)]
    pub always_request_admin_on_startup: bool,
    /// Start with the dashboard hidden and the tray icon as the way back in.
    ///
    /// Independent of operating-system auto-launch: this decides whether the
    /// dashboard is shown when the process launches, whoever launched it. The
    /// startup path ignores it while `menu_bar_icon_hidden` is on, because the
    /// tray is then the only way back into a hidden dashboard. Off by default,
    /// which is how the app launched before the preference existed.
    #[serde(default)]
    pub start_minimized: bool,
    /// JSON object of expansion feature-name -> boolean flag. Stored as a
    /// serialized string; defaults to an empty object so every flag is off.
    #[serde(default = "default_expansion_flags")]
    pub expansion_flags: String,
    /// Where the dictation pill anchors on screen. Accepted values are
    /// "top" or "bottom"; any other value is treated as the default
    /// "bottom" so legacy data never breaks the UI.
    #[serde(default = "default_pill_placement")]
    pub pill_placement: String,
    /// Delay (ms) between a hands-free stop and the actual paste/type
    /// action. NULL disables the delay (immediate paste on stop).
    #[serde(default)]
    pub hands_free_delay_ms: Option<i64>,
    #[serde(default)]
    pub in_dictation_style_switching_enabled: bool,
    /// Which modifier double-tap replays the pill outline. Accepted values are
    /// "none", "alt", "shift" and "control"; the default disables the gesture.
    #[serde(default = "default_pill_locate_gesture_modifier")]
    pub pill_locate_gesture_modifier: String,
    #[serde(default = "default_hallucination_filter_enabled")]
    pub hallucination_filter_enabled: bool,
    /// Style short dictations with the deterministic local transforms instead
    /// of the configured provider. Default on.
    #[serde(default = "default_true")]
    pub fast_style_short_dictations_enabled: bool,
    #[serde(default)]
    pub review_before_insert: Option<bool>,
    #[serde(default)]
    pub agent_enabled_tools: Option<String>,
    #[serde(default = "default_agent_max_iterations")]
    pub agent_max_iterations: i64,
    #[serde(default = "default_agent_permission_timeout_ms")]
    pub agent_permission_timeout_ms: i64,
    /// Deterministic spoken formatting / scratch-that. Default on.
    #[serde(default = "default_true")]
    pub spoken_commands_enabled: bool,
    /// Automatically add corrected names and words as glossary terms when
    /// the user edits a transcription. Enabled by default.
    #[serde(default = "default_auto_learn_dictionary_enabled")]
    pub auto_learn_dictionary_enabled: bool,
    /// Watch the target app after dictation and offer to add corrected names
    /// as glossary terms. Disabled by default because it polls the focused
    /// text field through the accessibility APIs.
    #[serde(default)]
    pub auto_learn_from_edits_enabled: bool,
    /// Opt-in consent for sending dictionary terms as ElevenLabs keyterms,
    /// which adds a 20% transcription surcharge. Off by default.
    #[serde(default)]
    pub eleven_labs_keyterms_enabled: bool,
    /// Update channel this client is subscribed to: "stable" or "beta".
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    /// Hold the capture device open between dictations.
    ///
    /// These three were added to the TypeScript `UserPreferences` and the UI,
    /// but not to this struct, so `user_preferences_set` silently dropped them:
    /// the preference looked saved until the next launch read back the default.
    /// `serde` ignores unknown fields, so the mismatch was not an error anywhere
    /// -- the values simply never reached the database.
    #[serde(default)]
    pub keep_microphone_ready: bool,
    /// Seconds of audio from before the press that the recorder keeps.
    #[serde(default = "default_microphone_preroll_seconds")]
    pub microphone_preroll_seconds: f64,
    /// How long the device stays open after a dictation stops, in ms.
    #[serde(default)]
    pub microphone_linger_ms: i64,
    /// Opt-in: detect a start phrase while idle and a stop phrase while
    /// dictating. Disabled by default because the microphone stays active.
    #[serde(default)]
    pub voice_activation_enabled: bool,
    #[serde(default)]
    pub voice_activation_start_phrase: Option<String>,
    #[serde(default)]
    pub voice_activation_stop_phrase: Option<String>,
    #[serde(default = "default_voice_activation_sensitivity")]
    pub voice_activation_sensitivity: String,
    #[serde(default = "default_true")]
    pub voice_activation_visual_feedback: bool,
    #[serde(default = "default_true")]
    pub voice_activation_audible_feedback: bool,
    #[serde(default = "default_true")]
    pub voice_activation_retain_samples: bool,
    /// JSON array of retained sample descriptors. Audio files live beside the
    /// database; this column only describes them.
    #[serde(default = "default_voice_activation_samples")]
    pub voice_activation_samples: String,
    /// Which loading indicator the native pill draws: `verbatim` (the sweeping
    /// bar and text), `circular`, `circular-only`, `text-only`, or `line-only`.
    /// A missing or unknown value reads as `verbatim`.
    #[serde(default = "default_pill_loading_indicator")]
    pub pill_loading_indicator: String,
    /// Whether the native pill deforms against the window edges it meets.
    ///
    /// On by default and off-able from Settings. Off is the pill as it looked before
    /// the feature existed: the body stops squeezing and leaning, and nothing else
    /// changes -- dragging, the monitor-edge clamp and clicking are untouched, and the
    /// separate monitor-seam squish still applies.
    #[serde(default = "default_pill_boundary_deformation")]
    pub pill_boundary_deformation: bool,
}

fn default_voice_activation_sensitivity() -> String {
    "balanced".to_string()
}

fn default_voice_activation_samples() -> String {
    "[]".to_string()
}

/// The accepted loading indicator values. Anything else is `verbatim`, the
/// default for every existing user, so a bad value never hides loading.
pub const PILL_LOADING_INDICATOR_VALUES: &[&str] = &[
    "verbatim",
    "circular",
    "circular-only",
    "text-only",
    "line-only",
];

/// Maps a stored or received loading indicator value onto the accept-list.
///
/// Reads the accept-list itself rather than repeating it, so a sixth style
/// added there is accepted here with no second edit.
pub fn normalize_pill_loading_indicator(value: &str) -> &'static str {
    PILL_LOADING_INDICATOR_VALUES
        .iter()
        .copied()
        .find(|known| *known == value)
        .unwrap_or("verbatim")
}

fn default_pill_loading_indicator() -> String {
    "verbatim".to_string()
}

/// On: the feature is the shipped behaviour, so a payload that predates the
/// preference, and every existing row, keeps it.
fn default_pill_boundary_deformation() -> bool {
    true
}

fn default_hallucination_filter_enabled() -> bool {
    true
}

fn default_agent_max_iterations() -> i64 {
    20
}

fn default_agent_permission_timeout_ms() -> i64 {
    60_000
}

fn default_auto_learn_dictionary_enabled() -> bool {
    true
}

fn default_true() -> bool {
    true
}

fn default_expansion_flags() -> String {
    "{}".to_string()
}

fn default_update_channel() -> String {
    "stable".to_string()
}

fn default_pill_reset_monitor_strategy() -> String {
    "current".to_string()
}

fn default_dictation_pill_visibility() -> String {
    "while_active".to_string()
}

fn default_dictation_limit_minutes() -> i64 {
    DEFAULT_DICTATION_LIMIT_MINUTES
}

fn default_dictation_audio_dim() -> f64 {
    1.0
}

fn default_preserve_audio_on_failure() -> bool {
    true
}

fn default_pill_placement() -> String {
    "bottom".to_string()
}

fn default_pill_locate_gesture_modifier() -> String {
    "none".to_string()
}

/// Matches the recorder's own default and the TypeScript field's fallback, so a
/// row written before this preference existed behaves like one saved with the
/// slider untouched.
fn default_microphone_preroll_seconds() -> f64 {
    0.5
}

#[cfg(test)]
mod voice_activation_tests {
    use super::UserPreferences;
    use serde_json::json;

    #[test]
    fn voice_activation_defaults_are_off_and_balanced() {
        let payload = json!({ "userId": "user-1" });
        let prefs: UserPreferences = serde_json::from_value(payload).unwrap();
        assert!(!prefs.voice_activation_enabled);
        assert_eq!(prefs.voice_activation_sensitivity, "balanced");
        assert!(prefs.voice_activation_visual_feedback);
        assert!(prefs.voice_activation_audible_feedback);
        assert!(prefs.voice_activation_retain_samples);
        assert_eq!(prefs.voice_activation_samples, "[]");
        assert!(prefs.voice_activation_start_phrase.is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn expansion_flags_defaults_to_empty_object_when_missing() {
        let payload = json!({
            "userId": "user-1",
            "transcriptionMode": "online",
        });
        let prefs: UserPreferences = serde_json::from_value(payload).unwrap();
        assert_eq!(prefs.expansion_flags, "{}");
    }

    #[test]
    fn expansion_flags_preserves_explicit_value() {
        let payload = json!({
            "userId": "user-1",
            "transcriptionMode": "online",
            "expansionFlags": "{\"meetingNotesEnabled\":true}",
        });
        let prefs: UserPreferences = serde_json::from_value(payload).unwrap();
        assert_eq!(prefs.expansion_flags, "{\"meetingNotesEnabled\":true}");
    }
}

#[cfg(test)]
mod pill_loading_indicator_tests {
    use super::*;

    #[test]
    fn known_values_pass_through_and_anything_else_is_verbatim() {
        assert_eq!(normalize_pill_loading_indicator("circular"), "circular");
        assert_eq!(
            normalize_pill_loading_indicator("circular-only"),
            "circular-only"
        );
        assert_eq!(normalize_pill_loading_indicator("text-only"), "text-only");
        assert_eq!(normalize_pill_loading_indicator("line-only"), "line-only");
        assert_eq!(normalize_pill_loading_indicator("verbatim"), "verbatim");
        assert_eq!(normalize_pill_loading_indicator(""), "verbatim");
        assert_eq!(normalize_pill_loading_indicator("Circular"), "verbatim");
        assert_eq!(
            normalize_pill_loading_indicator("Circular-Only"),
            "verbatim"
        );
        assert_eq!(normalize_pill_loading_indicator("spinner"), "verbatim");
    }

    #[test]
    fn default_value_is_verbatim() {
        assert_eq!(default_pill_loading_indicator(), "verbatim");
    }

    #[test]
    fn every_listed_value_is_accepted_as_itself() {
        for value in PILL_LOADING_INDICATOR_VALUES {
            assert_eq!(normalize_pill_loading_indicator(value), *value);
        }
        assert_eq!(PILL_LOADING_INDICATOR_VALUES.len(), 5);
    }
}

#[cfg(test)]
mod pill_boundary_deformation_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_preference_is_on_by_default() {
        assert!(default_pill_boundary_deformation());
    }

    #[test]
    fn a_payload_that_predates_the_preference_keeps_the_feature() {
        // An older desktop, or a stored row written before the column existed, must
        // not silently turn the feature off.
        let payload = json!({
            "userId": "user-1",
            "transcriptionMode": "online",
        });
        let prefs: UserPreferences = serde_json::from_value(payload).unwrap();
        assert!(prefs.pill_boundary_deformation);
    }

    #[test]
    fn an_explicit_off_survives_deserialization() {
        // The whole point of the toggle: false must not be read as "missing".
        let payload = json!({
            "userId": "user-1",
            "transcriptionMode": "online",
            "pillBoundaryDeformation": false,
        });
        let prefs: UserPreferences = serde_json::from_value(payload).unwrap();
        assert!(!prefs.pill_boundary_deformation);
    }
}
