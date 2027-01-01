pub mod api_key_queries;
pub mod app_target_queries;
pub mod chat_message_queries;
mod consolidation;
pub mod conversation_queries;
pub mod daily_activity_queries;
pub mod hotkey_queries;
pub mod local_data_write_gate;
pub mod open;
pub mod paired_remote_device_queries;
pub mod pill_position_queries;
pub mod preferences_queries;
pub mod term_queries;
#[cfg(test)]
pub(crate) mod test_support;
pub mod tone_queries;
pub mod transcription_queries;
pub mod user_queries;

pub const RECORDING_DURATION_MIGRATION_SQL: &str =
    include_str!("migrations/099_recording_duration.sql");
pub const BACKFILL_RECORDING_DURATION_MIGRATION_SQL: &str =
    include_str!("migrations/100_backfill_recording_duration.sql");
pub const PILL_LOADING_INDICATOR_MIGRATION_SQL: &str =
    include_str!("migrations/101_pill_loading_indicator.sql");
/// Whether the dashboard is hidden when mausVoice launches. Read by the native
/// startup path before the renderer loads, which is why it is a column and not
/// renderer-only state.
pub const START_MINIMIZED_MIGRATION_SQL: &str = include_str!("migrations/102_start_minimized.sql");
pub const API_KEY_CUSTOM_STREAMING_CONFIG_MIGRATION_SQL: &str =
    include_str!("migrations/106_api_key_custom_streaming_config.sql");
pub const REMOVE_OPENCLAW_AGENT_MODE_MIGRATION_SQL: &str =
    include_str!("migrations/107_remove_openclaw_agent_mode.sql");
pub const DROP_OPENCLAW_CREDENTIAL_COLUMNS_MIGRATION_SQL: &str =
    include_str!("migrations/108_drop_openclaw_credential_columns.sql");
/// The base took 107 and 108 while this branch was open, so the pill column
/// takes the next free version rather than renumbering an applied migration.
pub const PILL_BOUNDARY_DEFORMATION_MIGRATION_SQL: &str =
    include_str!("migrations/109_pill_boundary_deformation.sql");
pub const VOICE_ACTIVATION_MIGRATION_SQL: &str =
    include_str!("migrations/104_voice_activation.sql");

pub const DB_FILENAME: &str = "mausvoice.db";
pub const DB_CONNECTION: &str = "sqlite:mausvoice.db";

pub const SCHEMA_SQL: &str = include_str!("migrations/000_schema.sql");
pub const USER_PROFILES_MIGRATION_SQL: &str = include_str!("migrations/001_user_profiles.sql");
pub const TRANSCRIPTIONS_MIGRATION_SQL: &str = include_str!("migrations/002_transcriptions.sql");
pub const TERMS_MIGRATION_SQL: &str = include_str!("migrations/003_terms.sql");
pub const HOTKEYS_MIGRATION_SQL: &str = include_str!("migrations/004_hotkeys.sql");
pub const DROP_USERS_MIGRATION_SQL: &str = include_str!("migrations/005_drop_users.sql");
pub const USER_PREFERRED_MICROPHONE_MIGRATION_SQL: &str =
    include_str!("migrations/006_user_preferred_microphone.sql");
pub const USER_PLAY_INTERACTION_CHIME_MIGRATION_SQL: &str =
    include_str!("migrations/007_user_interaction_chime.sql");
pub const TRANSCRIPTION_AUDIO_MIGRATION_SQL: &str =
    include_str!("migrations/008_transcription_audio.sql");
pub const API_KEYS_MIGRATION_SQL: &str = include_str!("migrations/009_api_keys.sql");
pub const USER_AI_PREFERENCES_MIGRATION_SQL: &str =
    include_str!("migrations/010_user_ai_preferences.sql");
pub const TRANSCRIPTION_INFERENCE_METADATA_MIGRATION_SQL: &str =
    include_str!("migrations/011_transcription_inference_metadata.sql");
pub const TERMS_IS_REPLACEMENT_MIGRATION_SQL: &str =
    include_str!("migrations/012_terms_is_replacement.sql");
pub const TRANSCRIPTION_PROCESSING_METADATA_MIGRATION_SQL: &str =
    include_str!("migrations/013_transcription_processing_metadata.sql");
pub const USER_WORD_STATS_MIGRATION_SQL: &str = include_str!("migrations/014_user_word_stats.sql");
pub const USER_PREFERENCES_MIGRATION_SQL: &str =
    include_str!("migrations/015_user_preferences.sql");
pub const TRANSCRIPTION_WARNINGS_MIGRATION_SQL: &str =
    include_str!("migrations/016_transcription_warnings.sql");
pub const USER_PREFERRED_LANGUAGE_MIGRATION_SQL: &str =
    include_str!("migrations/017_user_preferred_language.sql");
pub const TONES_MIGRATION_SQL: &str = include_str!("migrations/018_tones.sql");
pub const APP_TARGETS_MIGRATION_SQL: &str = include_str!("migrations/019_app_targets.sql");
pub const APP_TARGET_TONE_ID_MIGRATION_SQL: &str =
    include_str!("migrations/020_app_target_tone_id.sql");
// NOTE: Migration "version" numbers here are the tauri_plugin_sql migration
// versions, NOT sequential filenames. Some version numbers (e.g. 021)
// were removed/rebased during early development before public release and
// are intentionally absent — inserting placeholders would re-run them
// against existing databases. 070 was in that set until this build claimed
// it: it is `070_post_process_fallback`, which runs *after* the
// consolidation step rather than being folded into it, so it is a real
// migration and deliberately absent from
// RETIRED_CONSOLIDATION_ERA_VERSIONS. Version 069 was historically absent as
// well,
// but is now the single post-0.1.5 consolidation step: 0.1.5 shipped through
// 68, and every schema change after it lives in
// migrations/069_consolidated_v0_1_6_schema.sql. The gap in filenames is
// cosmetic only; the `version:` field in the vec![] below is what the plugin
// keys off.
pub const USER_PREFERENCES_INITIAL_TONES_MIGRATION_SQL: &str =
    include_str!("migrations/022_user_preferences_initial_tones.sql");
pub const APP_TARGET_ICON_PATH_MIGRATION_SQL: &str =
    include_str!("migrations/023_app_target_icon_path.sql");
pub const CLEANUP_DEFAULT_TONES_MIGRATION_SQL: &str =
    include_str!("migrations/024_cleanup_default_tones.sql");
pub const USER_PREFERENCES_DEVICE_MIGRATION_SQL: &str =
    include_str!("migrations/025_user_preferences_device.sql");
pub const API_KEY_MODEL_MIGRATION_SQL: &str = include_str!("migrations/026_api_key_model.sql");
pub const USER_PREFERENCES_OLLAMA_MIGRATION_SQL: &str =
    include_str!("migrations/027_user_preferences_ollama.sql");
pub const USER_HAS_FINISHED_TUTORIAL_MIGRATION_SQL: &str =
    include_str!("migrations/028_user_has_finished_tutorial.sql");
pub const USER_PREFERENCES_GOT_STARTED_AT_MIGRATION_SQL: &str =
    include_str!("migrations/029_user_preferences_got_started_at.sql");
pub const GPU_ENUMERATION_ENABLED_MIGRATION_SQL: &str =
    include_str!("migrations/030_gpu_enumeration_enabled.sql");
pub const PASTE_KEYBIND_MIGRATION_SQL: &str = include_str!("migrations/031_paste_keybind.sql");
pub const APP_TARGET_PASTE_KEYBIND_MIGRATION_SQL: &str =
    include_str!("migrations/032_app_target_paste_keybind.sql");
pub const TRANSCRIPTION_TIMING_METRICS_MIGRATION_SQL: &str =
    include_str!("migrations/033_transcription_timing_metrics.sql");
pub const API_KEY_OPENROUTER_CONFIG_MIGRATION_SQL: &str =
    include_str!("migrations/034_api_key_openrouter_config.sql");
pub const API_KEY_BASE_URL_MIGRATION_SQL: &str =
    include_str!("migrations/035_api_key_base_url.sql");
pub const API_KEY_AZURE_REGION_MIGRATION_SQL: &str =
    include_str!("migrations/036_api_key_azure_region.sql");
pub const AGENT_MODE_MIGRATION_SQL: &str = include_str!("migrations/037_agent_mode.sql");
pub const LAST_SEEN_FEATURE_MIGRATION_SQL: &str =
    include_str!("migrations/038_last_seen_feature.sql");
pub const IS_ENTERPRISE_MIGRATION_SQL: &str = include_str!("migrations/039_is_enterprise.sql");
pub const LANGUAGE_SWITCH_MIGRATION_SQL: &str = include_str!("migrations/040_language_switch.sql");
pub const MICROPHONE_TO_PREFERENCES_MIGRATION_SQL: &str =
    include_str!("migrations/041_microphone_to_preferences.sql");
pub const USER_COHORT_MIGRATION_SQL: &str = include_str!("migrations/042_user_cohort.sql");
pub const IGNORE_UPDATE_DIALOG_MIGRATION_SQL: &str =
    include_str!("migrations/043_ignore_update_dialog.sql");
pub const USER_COMPANY_TITLE_MIGRATION_SQL: &str =
    include_str!("migrations/044_user_company_title.sql");
pub const INCOGNITO_MODE_MIGRATION_SQL: &str = include_str!("migrations/045_incognito_mode.sql");
pub const DICTATION_PILL_VISIBILITY_MIGRATION_SQL: &str =
    include_str!("migrations/046_dictation_pill_visibility.sql");
pub const TRANSCRIPTION_SANITIZED_TRANSCRIPT_MIGRATION_SQL: &str =
    include_str!("migrations/047_transcription_sanitized_transcript.sql");
pub const USER_STYLING_MODE_MIGRATION_SQL: &str =
    include_str!("migrations/048_user_styling_mode.sql");
pub const USER_SELECTED_TONE_ID_MIGRATION_SQL: &str =
    include_str!("migrations/049_user_selected_tone_id.sql");
pub const USER_ACTIVE_TONE_IDS_MIGRATION_SQL: &str =
    include_str!("migrations/050_user_active_tone_ids.sql");
pub const ADDITIONAL_DICTATION_LANGUAGES_MIGRATION_SQL: &str =
    include_str!("migrations/051_additional_dictation_languages.sql");
pub const USE_NEW_BACKEND_MIGRATION_SQL: &str = include_str!("migrations/052_use_new_backend.sql");
pub const OPENCLAW_PREFERENCES_MIGRATION_SQL: &str =
    include_str!("migrations/053_openclaw_preferences.sql");
pub const USER_STREAK_MIGRATION_SQL: &str = include_str!("migrations/054_user_streak.sql");
pub const USER_REFERRAL_SOURCE_MIGRATION_SQL: &str =
    include_str!("migrations/055_user_referral_source.sql");
pub const API_KEY_INCLUDE_V1_PATH_MIGRATION_SQL: &str =
    include_str!("migrations/056_api_key_include_v1_path.sql");
pub const REALTIME_OUTPUT_MIGRATION_SQL: &str = include_str!("migrations/057_realtime_output.sql");
pub const REMOTE_OUTPUT_AND_DEVICES_MIGRATION_SQL: &str =
    include_str!("migrations/058_remote_output_and_devices.sql");
pub const REMOTE_OUTPUT_AND_DEVICES_COMPAT_MIGRATION_SQL: &str =
    include_str!("migrations/059_remote_output_and_devices.sql");
pub const REMOTE_RECEIVER_PORT_MIGRATION_SQL: &str =
    include_str!("migrations/060_remote_receiver_port.sql");
pub const REMOTE_RECEIVER_AUTO_START_MIGRATION_SQL: &str =
    include_str!("migrations/061_remote_receiver_auto_start.sql");
pub const TRANSCRIPTION_REMOTE_STATUS_MIGRATION_SQL: &str =
    include_str!("migrations/062_transcription_remote_status.sql");
pub const CONVERSATIONS_AND_CHAT_MESSAGES_MIGRATION_SQL: &str =
    include_str!("migrations/063_conversations_and_chat_messages.sql");
pub const DICTATION_AUDIO_DIM_MIGRATION_SQL: &str =
    include_str!("migrations/064_dictation_audio_dim.sql");
pub const DICTATION_LIMIT_MINUTES_MIGRATION_SQL: &str =
    include_str!("migrations/065_dictation_limit_minutes.sql");
pub const MENU_BAR_ICON_HIDDEN_MIGRATION_SQL: &str =
    include_str!("migrations/066_menu_bar_icon_hidden.sql");
pub const INSERTION_METHOD_MIGRATION_SQL: &str =
    include_str!("migrations/067_insertion_method.sql");
pub const APP_TARGET_INSERTION_METHOD_MIGRATION_SQL: &str =
    include_str!("migrations/068_app_target_insertion_method.sql");
/// The single post-0.1.5 consolidation step: every schema change that shipped
/// after the 0.1.5 release (former migrations 071-088) plus the 0.1.6 update
/// channel column, folded into one migration.
pub const CONSOLIDATED_V0_1_6_MIGRATION_SQL: &str =
    include_str!("migrations/069_consolidated_v0_1_6_schema.sql");
/// Persists `post_process_fallback`, the row-level marker for a transcription
/// that was saved after post-processing failed and local fast styling took over.
pub const POST_PROCESS_FALLBACK_MIGRATION_SQL: &str =
    include_str!("migrations/070_post_process_fallback.sql");
/// `user_profiles.created_at` / `onboarded_at`, the real account-creation and
/// onboarding instants the TS `User` type promises. Until this step they were
/// fabricated at every read, which pinned the release-dialog gate shut and
/// reported a tenure of zero days to analytics.
///
/// The version is 89, not 70: versions 71-88 are the retirement window for the
/// steps the 0.1.6 consolidation folded into 69 (see `db::open`), and some of
/// them genuinely shipped on intermediate builds. Any number inside that window
/// would be checksum-compared against those databases and a mismatch quarantines
/// the user's file. 89 sits above the window, so it is a plain forward step.
pub const USER_PROFILE_TIMESTAMPS_MIGRATION_SQL: &str =
    include_str!("migrations/089_user_profile_timestamps.sql");
/// Ids whose transcription row is gone but whose audio snapshot outlived the
/// delete, so `drain_pending_audio_deletions` can still find and remove it.
///
/// Version 90 for the same reason 89 is 89: 71-88 are the retirement window for
/// the steps folded into 69, and a number inside it would be checksum-compared
/// against databases that already applied some of those steps individually.
pub const PENDING_AUDIO_DELETIONS_MIGRATION_SQL: &str =
    include_str!("migrations/090_pending_audio_deletions.sql");
/// Daily word totals and idempotency keys for live usage metering plus the
/// transcription-history backfill.
pub const DAILY_WORD_ACTIVITY_MIGRATION_SQL: &str =
    include_str!("migrations/091_daily_word_activity.sql");
/// Persists semantic post-processing edit failures, their per-row retry-chain
/// count, and the durable one-pass automatic-recovery guard. Numbered 92: the
/// consolidation branch took 91 for `daily_word_activity` first.
pub const POST_PROCESS_EDIT_FAILURE_MIGRATION_SQL: &str =
    include_str!("migrations/092_post_process_edit_failure.sql");
/// Persists the tone and language a claimed recovery pass must reuse.
pub const POST_PROCESS_EDIT_RETRY_CONTEXT_MIGRATION_SQL: &str =
    include_str!("migrations/093_post_process_edit_retry_context.sql");
/// Persists the failure count a recovery claim was written at.
pub const POST_PROCESS_EDIT_RETRY_CLAIM_COUNT_MIGRATION_SQL: &str =
    include_str!("migrations/094_post_process_edit_retry_claim_count.sql");
/// Whether a short dictation in a prose style is styled by the deterministic
/// local transforms instead of the configured provider. Default on.
///
/// Numbered 95 because 91 to 94 are taken by the consolidation branch. Like
/// them it sits above the 71-88 retirement window, for the reason
/// [`PENDING_AUDIO_DELETIONS_MIGRATION_SQL`] gives: a number inside the window
/// is checksum-compared against databases that already applied those steps.
pub const FAST_STYLE_SHORT_DICTATIONS_MIGRATION_SQL: &str =
    include_str!("migrations/095_fast_style_short_dictations.sql");
/// Whether a modifier double-tap replays the pill's outline so a person can
/// find it on screen. "none" by default.
pub const PILL_LOCATE_GESTURE_MIGRATION_SQL: &str =
    include_str!("migrations/096_pill_locate_gesture.sql");
/// Where the dictation pill was last parked. A table rather than a
/// `user_preferences` column because the renderer upserts that whole row from
/// state that knows nothing about window geometry, and would null it on the
/// next unrelated preference save.
pub const PILL_POSITION_MIGRATION_SQL: &str = include_str!("migrations/097_pill_position.sql");
pub const MICROPHONE_READINESS_MIGRATION_SQL: &str =
    include_str!("migrations/098_microphone_readiness.sql");
/// Per-style overrides for the on-device writing engine, as a JSON object keyed
/// by tone id. NULL keeps every built-in style on its built-in profile.
pub const LOCAL_STYLE_PROFILES_MIGRATION_SQL: &str =
    include_str!("migrations/103_local_style_profiles.sql");
/// Marks a History row whose transcription failed and whose audio is waiting for
/// a retry, so audio retention keeps a bounded number of them.
pub const RECOVERY_PENDING_MIGRATION_SQL: &str =
    include_str!("migrations/105_recovery_pending.sql");
/// Schema pieces folded into [`CONSOLIDATED_V0_1_6_MIGRATION_SQL`] /
/// [`migrations`]: `preserve_audio_on_failure`, `transcription_path`,
/// `pill_placement`, `hands_free_delay_ms`, `auto_learn_dictionary_enabled`,
/// `auto_learn_from_edits_enabled`, and `eleven_labs_keyterms_enabled`.
pub fn migrations() -> Vec<tauri_plugin_sql::Migration> {
    vec![
        tauri_plugin_sql::Migration {
            version: 1,
            description: "create_users_table",
            sql: SCHEMA_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 2,
            description: "create_user_profiles_table",
            sql: USER_PROFILES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 3,
            description: "create_transcriptions_table",
            sql: TRANSCRIPTIONS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 4,
            description: "create_terms_table",
            sql: TERMS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 5,
            description: "create_hotkeys_table",
            sql: HOTKEYS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 6,
            description: "drop_users_table",
            sql: DROP_USERS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 7,
            description: "add_user_preferred_microphone",
            sql: USER_PREFERRED_MICROPHONE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 8,
            description: "add_user_play_interaction_chime",
            sql: USER_PLAY_INTERACTION_CHIME_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 9,
            description: "add_transcription_audio_columns",
            sql: TRANSCRIPTION_AUDIO_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 10,
            description: "create_api_keys_table",
            sql: API_KEYS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 11,
            description: "add_user_ai_preferences",
            sql: USER_AI_PREFERENCES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 12,
            description: "add_transcription_inference_metadata",
            sql: TRANSCRIPTION_INFERENCE_METADATA_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 13,
            description: "add_terms_is_replacement",
            sql: TERMS_IS_REPLACEMENT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 14,
            description: "add_transcription_processing_metadata",
            sql: TRANSCRIPTION_PROCESSING_METADATA_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 15,
            description: "add_user_word_stats",
            sql: USER_WORD_STATS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 16,
            description: "create_user_preferences",
            sql: USER_PREFERENCES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 17,
            description: "add_transcription_warnings",
            sql: TRANSCRIPTION_WARNINGS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 18,
            description: "add_user_preferred_language",
            sql: USER_PREFERRED_LANGUAGE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 19,
            description: "create_tones_table",
            sql: TONES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 20,
            description: "create_app_targets_table",
            sql: APP_TARGETS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 21,
            description: "add_app_target_tone_id",
            sql: APP_TARGET_TONE_ID_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 22,
            description: "add_initial_tones_flag",
            sql: USER_PREFERENCES_INITIAL_TONES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 23,
            description: "add_app_target_icon_path",
            sql: APP_TARGET_ICON_PATH_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 24,
            description: "cleanup_default_tones",
            sql: CLEANUP_DEFAULT_TONES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 25,
            description: "add_user_preferences_device",
            sql: USER_PREFERENCES_DEVICE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 26,
            description: "add_api_key_model",
            sql: API_KEY_MODEL_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 27,
            description: "add_user_preferences_ollama",
            sql: USER_PREFERENCES_OLLAMA_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 28,
            description: "add_user_has_finished_tutorial",
            sql: USER_HAS_FINISHED_TUTORIAL_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 29,
            description: "add_user_preferences_got_started_at",
            sql: USER_PREFERENCES_GOT_STARTED_AT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 30,
            description: "add_gpu_enumeration_enabled",
            sql: GPU_ENUMERATION_ENABLED_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 31,
            description: "add_paste_keybind",
            sql: PASTE_KEYBIND_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 32,
            description: "add_app_target_paste_keybind",
            sql: APP_TARGET_PASTE_KEYBIND_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 33,
            description: "add_transcription_timing_metrics",
            sql: TRANSCRIPTION_TIMING_METRICS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 34,
            description: "add_api_key_openrouter_config",
            sql: API_KEY_OPENROUTER_CONFIG_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 35,
            description: "add_api_key_base_url",
            sql: API_KEY_BASE_URL_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 36,
            description: "add_api_key_azure_region",
            sql: API_KEY_AZURE_REGION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 37,
            description: "add_agent_mode",
            sql: AGENT_MODE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 38,
            description: "add_last_seen_feature",
            sql: LAST_SEEN_FEATURE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 39,
            description: "add_is_enterprise",
            sql: IS_ENTERPRISE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 40,
            description: "add_language_switch",
            sql: LANGUAGE_SWITCH_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 41,
            description: "move_microphone_to_preferences",
            sql: MICROPHONE_TO_PREFERENCES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 42,
            description: "add_user_cohort",
            sql: USER_COHORT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 43,
            description: "add_ignore_update_dialog",
            sql: IGNORE_UPDATE_DIALOG_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 44,
            description: "add_user_company_title",
            sql: USER_COMPANY_TITLE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 45,
            description: "add_incognito_mode",
            sql: INCOGNITO_MODE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 46,
            description: "add_dictation_pill_visibility",
            sql: DICTATION_PILL_VISIBILITY_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 47,
            description: "add_transcription_sanitized_transcript",
            sql: TRANSCRIPTION_SANITIZED_TRANSCRIPT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 48,
            description: "add_user_styling_mode",
            sql: USER_STYLING_MODE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 49,
            description: "add_user_selected_tone_id",
            sql: USER_SELECTED_TONE_ID_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 50,
            description: "add_user_active_tone_ids",
            sql: USER_ACTIVE_TONE_IDS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 51,
            description: "add_additional_dictation_languages",
            sql: ADDITIONAL_DICTATION_LANGUAGES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 52,
            description: "add_use_new_backend",
            sql: USE_NEW_BACKEND_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 53,
            description: "add_openclaw_preferences",
            sql: OPENCLAW_PREFERENCES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 54,
            description: "add_user_streak",
            sql: USER_STREAK_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 55,
            description: "add_user_referral_source",
            sql: USER_REFERRAL_SOURCE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 56,
            description: "add_api_key_include_v1_path",
            sql: API_KEY_INCLUDE_V1_PATH_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 57,
            description: "add_realtime_output",
            sql: REALTIME_OUTPUT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 58,
            description: "add_remote_output_and_paired_devices",
            sql: REMOTE_OUTPUT_AND_DEVICES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 59,
            description: "remote_output_and_devices_compatibility_noop",
            sql: REMOTE_OUTPUT_AND_DEVICES_COMPAT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 60,
            description: "add_remote_receiver_port",
            sql: REMOTE_RECEIVER_PORT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 61,
            description: "add_remote_receiver_auto_start",
            sql: REMOTE_RECEIVER_AUTO_START_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 62,
            description: "add_transcription_remote_status",
            sql: TRANSCRIPTION_REMOTE_STATUS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 63,
            description: "create_conversations_and_chat_messages_tables",
            sql: CONVERSATIONS_AND_CHAT_MESSAGES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 64,
            description: "add_dictation_audio_dim",
            sql: DICTATION_AUDIO_DIM_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 65,
            description: "add_dictation_limit_minutes",
            sql: DICTATION_LIMIT_MINUTES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 66,
            description: "add_menu_bar_icon_hidden",
            sql: MENU_BAR_ICON_HIDDEN_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 67,
            description: "add_insertion_method",
            sql: INSERTION_METHOD_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 68,
            description: "add_app_target_insertion_method",
            sql: APP_TARGET_INSERTION_METHOD_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 69,
            description: "consolidated_v0_1_6_schema",
            sql: CONSOLIDATED_V0_1_6_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 70,
            description: "post_process_fallback",
            sql: POST_PROCESS_FALLBACK_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 89,
            description: "add_user_profile_timestamps",
            sql: USER_PROFILE_TIMESTAMPS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 90,
            description: "create_pending_audio_deletions_table",
            sql: PENDING_AUDIO_DELETIONS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 91,
            description: "create_daily_word_activity_tables",
            sql: DAILY_WORD_ACTIVITY_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 92,
            description: "post_process_edit_failure",
            sql: POST_PROCESS_EDIT_FAILURE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 93,
            description: "post_process_edit_retry_context",
            sql: POST_PROCESS_EDIT_RETRY_CONTEXT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 94,
            description: "post_process_edit_retry_claim_count",
            sql: POST_PROCESS_EDIT_RETRY_CLAIM_COUNT_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 95,
            description: "add_fast_style_short_dictations_enabled",
            sql: FAST_STYLE_SHORT_DICTATIONS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 96,
            description: "add_pill_locate_gesture_modifier",
            sql: PILL_LOCATE_GESTURE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 97,
            description: "create_pill_position_table",
            sql: PILL_POSITION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 98,
            description: "add_microphone_readiness_preferences",
            sql: MICROPHONE_READINESS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 99,
            description: "recording_duration",
            sql: RECORDING_DURATION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 100,
            description: "backfill_recording_duration",
            sql: BACKFILL_RECORDING_DURATION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 101,
            description: "add_pill_loading_indicator",
            sql: PILL_LOADING_INDICATOR_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 102,
            description: "add_start_minimized",
            sql: START_MINIMIZED_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            // Version 103 is the base branch's local-style profile migration.
            version: 103,
            description: "local_style_profiles",
            sql: LOCAL_STYLE_PROFILES_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            // The base took 104 for voice activation while this branch was open.
            version: 104,
            description: "voice_activation",
            sql: VOICE_ACTIVATION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            // The updated base reserves version 105 for recovery-pending.
            version: 105,
            description: "recovery_pending",
            sql: RECOVERY_PENDING_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            // This PR's config column follows the base migration to avoid a
            // version collision on databases upgrading from the updated base.
            version: 106,
            description: "add_api_key_custom_streaming_config",
            sql: API_KEY_CUSTOM_STREAMING_CONFIG_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 107,
            description: "remove_openclaw_agent_mode",
            sql: REMOVE_OPENCLAW_AGENT_MODE_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 108,
            description: "drop_openclaw_credential_columns",
            sql: DROP_OPENCLAW_CREDENTIAL_COLUMNS_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            // The base shipped 107 and 108 while this branch was open, so the pill
            // column takes the next free version rather than renumbering an
            // applied one.
            version: 109,
            description: "add_pill_boundary_deformation",
            sql: PILL_BOUNDARY_DEFORMATION_MIGRATION_SQL,
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
    ]
}

#[cfg(test)]
mod migration_contract_tests {
    use super::migrations;
    use std::collections::HashSet;

    #[test]
    fn migration_versions_are_unique_and_custom_config_follows_base_upgrade() {
        let registered = migrations();
        let versions = registered
            .iter()
            .map(|migration| migration.version)
            .collect::<HashSet<_>>();
        assert_eq!(versions.len(), registered.len());

        let recovery_pending = registered
            .iter()
            .find(|migration| migration.description == "recovery_pending")
            .expect("the base recovery marker migration must be registered");
        let custom_config = registered
            .iter()
            .find(|migration| migration.description == "add_api_key_custom_streaming_config")
            .expect("the custom streaming config migration must be registered");
        let boundary_deformation = registered
            .iter()
            .find(|migration| migration.description == "add_pill_boundary_deformation")
            .expect("the pill boundary deformation migration must be registered");
        let openclaw_removal = registered
            .iter()
            .find(|migration| migration.description == "remove_openclaw_agent_mode")
            .expect("the openclaw agent mode removal must be registered");
        let openclaw_columns = registered
            .iter()
            .find(|migration| migration.description == "drop_openclaw_credential_columns")
            .expect("the openclaw credential drop must be registered");
        assert_eq!(recovery_pending.version, 105);
        assert_eq!(custom_config.version, 106);
        assert_eq!(openclaw_removal.version, 107);
        assert_eq!(openclaw_columns.version, 108);
        assert_eq!(boundary_deformation.version, 109);
    }
}
