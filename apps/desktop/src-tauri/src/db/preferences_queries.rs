use sqlx::{sqlite::SqliteRow, Row, SqlitePool};

use crate::domain::{preferences::DEFAULT_DICTATION_LIMIT_MINUTES, UserPreferences};
const SEP: &str = "::";

/// Every `user_preferences` column, in the order `upsert_user_preferences`
/// binds its `?N` placeholders.
///
/// The writer's column list, its `VALUES` placeholder list, its `ON CONFLICT`
/// assignments and the reader's SELECT are all derived from this one list, so a
/// column cannot be written by one statement and forgotten by the others. The
/// `.bind()` chain is the one thing that cannot be: it is typed field by field,
/// so [`upsert_binds_every_column`] is the test that holds it to this list.
const USER_PREFERENCES_COLUMNS: &[&str] = &[
    "user_id",
    "transcription_mode",
    "transcription_api_key_id",
    "transcription_device",
    "transcription_model_size",
    "post_processing_mode",
    "post_processing_api_key_id",
    "post_processing_ollama_url",
    "post_processing_ollama_model",
    "agent_mode",
    "agent_mode_api_key_id",
    "openclaw_gateway_url",
    "openclaw_token",
    "active_tone_id",
    "got_started_at",
    "gpu_enumeration_enabled",
    "paste_keybind",
    "last_seen_feature",
    "language_switch_enabled",
    "secondary_dictation_language",
    "active_dictation_language",
    "additional_dictation_languages",
    "preferred_microphone",
    "ignore_update_dialog",
    "incognito_mode_enabled",
    "incognito_mode_include_in_stats",
    "preserve_audio_on_failure",
    "dictation_limit_minutes",
    "dictation_pill_visibility",
    "use_new_backend",
    "realtime_output_enabled",
    "remote_output_enabled",
    "remote_target_device_id",
    "remote_receiver_port",
    "remote_receiver_auto_start",
    "dictation_audio_dim",
    "menu_bar_icon_hidden",
    "insertion_method",
    "typing_speed_ms",
    "pill_reset_monitor_strategy",
    "always_request_admin_on_startup",
    "start_minimized",
    "pill_placement",
    "hands_free_delay_ms",
    "in_dictation_style_switching_enabled",
    "pill_locate_gesture_modifier",
    "hallucination_filter_enabled",
    "fast_style_short_dictations_enabled",
    "local_style_profiles",
    "review_before_insert",
    "agent_enabled_tools",
    "agent_max_iterations",
    "agent_permission_timeout_ms",
    "spoken_commands_enabled",
    "auto_learn_dictionary_enabled",
    "auto_learn_from_edits_enabled",
    "eleven_labs_keyterms_enabled",
    "expansion_flags",
    "update_channel",
    "keep_microphone_ready",
    "microphone_preroll_seconds",
    "microphone_linger_ms",
    "voice_activation_enabled",
    "voice_activation_start_phrase",
    "voice_activation_stop_phrase",
    "voice_activation_sensitivity",
    "voice_activation_visual_feedback",
    "voice_activation_audible_feedback",
    "voice_activation_retain_samples",
    "voice_activation_samples",
    "pill_loading_indicator",
    "pill_boundary_deformation",
];

/// The conflict key, and therefore the one column the `ON CONFLICT` clause
/// must not assign: it is the row's identity, not a value to overwrite.
const CONFLICT_KEY: &str = "user_id";

/// The one column whose stored value `upsert_user_preferences` preserves on
/// conflict. It has a dedicated single-column write path (see
/// [`expansion_flags_update_sql`]), so taking it from `excluded` here would
/// let a stale preferences snapshot undo a concurrent flag change.
const PRESERVED_ON_CONFLICT: &str = "expansion_flags";

fn user_preferences_column_list() -> String {
    USER_PREFERENCES_COLUMNS.join(",\n             ")
}

/// `?1, ?2, ...` for every column, so the placeholder count cannot drift away
/// from [`USER_PREFERENCES_COLUMNS`] the way a hand-written list would.
fn user_preferences_placeholder_list() -> String {
    (1..=USER_PREFERENCES_COLUMNS.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn user_preferences_conflict_assignments() -> String {
    let mut assignments = String::new();
    for column in USER_PREFERENCES_COLUMNS {
        if *column == CONFLICT_KEY {
            continue;
        }
        if !assignments.is_empty() {
            assignments.push_str(",\n            ");
        }
        if *column == PRESERVED_ON_CONFLICT {
            assignments.push_str(&format!("{column} = {column}"));
        } else {
            assignments.push_str(&format!("{column} = excluded.{column}"));
        }
    }
    assignments
}

fn serialize_additional_languages(languages: &Option<Vec<String>>) -> Option<String> {
    languages.as_ref().map(|languages| languages.join(SEP))
}

fn deserialize_additional_languages(value: Option<String>) -> Option<Vec<String>> {
    value.map(|v| {
        if v.is_empty() {
            Vec::new()
        } else {
            v.split(SEP).map(|s| s.to_owned()).collect()
        }
    })
}

/// Saves the whole preferences row and returns it as stored.
///
/// On conflict `expansion_flags` is deliberately preserved (see
/// [`PRESERVED_ON_CONFLICT`]), so the input can disagree with the row this
/// leaves behind: a caller that saved a stale snapshot got its own
/// `expansion_flags` back and kept rendering flags the database had already
/// moved on from. `RETURNING` reads the winning row out of the same
/// statement, so there is no second read that could race another writer, and
/// the value the caller receives is the value that was stored.
pub async fn upsert_user_preferences(
    pool: SqlitePool,
    preferences: &UserPreferences,
) -> Result<UserPreferences, sqlx::Error> {
    // The primary key bounds this to one row. Drain RETURNING through
    // completion before reporting success, including any final statement
    // error.
    let mut rows = sqlx::query(&format!(
        "INSERT INTO user_preferences ({})
             VALUES ({})
         ON CONFLICT(user_id) DO UPDATE SET
            {}
         RETURNING *",
        user_preferences_column_list(),
        user_preferences_placeholder_list(),
        user_preferences_conflict_assignments(),
    ))
    .bind(&preferences.user_id)
    .bind(&preferences.transcription_mode)
    .bind(&preferences.transcription_api_key_id)
    .bind(&preferences.transcription_device)
    .bind(&preferences.transcription_model_size)
    .bind(&preferences.post_processing_mode)
    .bind(&preferences.post_processing_api_key_id)
    .bind(&preferences.post_processing_ollama_url)
    .bind(&preferences.post_processing_ollama_model)
    .bind(&preferences.agent_mode)
    .bind(&preferences.agent_mode_api_key_id)
    .bind(&preferences.openclaw_gateway_url)
    .bind(&preferences.openclaw_token)
    .bind(&preferences.active_tone_id)
    .bind(preferences.got_started_at)
    .bind(preferences.gpu_enumeration_enabled)
    .bind(&preferences.paste_keybind)
    .bind(&preferences.last_seen_feature)
    .bind(preferences.language_switch_enabled)
    .bind(&preferences.secondary_dictation_language)
    .bind(&preferences.active_dictation_language)
    .bind(serialize_additional_languages(
        &preferences.additional_dictation_languages,
    ))
    .bind(&preferences.preferred_microphone)
    .bind(preferences.ignore_update_dialog)
    .bind(preferences.incognito_mode_enabled)
    .bind(preferences.incognito_mode_include_in_stats)
    .bind(preferences.preserve_audio_on_failure)
    .bind(preferences.dictation_limit_minutes)
    .bind(&preferences.dictation_pill_visibility)
    .bind(preferences.use_new_backend)
    .bind(preferences.realtime_output_enabled)
    .bind(preferences.remote_output_enabled)
    .bind(&preferences.remote_target_device_id)
    .bind(preferences.remote_receiver_port)
    .bind(preferences.remote_receiver_auto_start)
    .bind(preferences.dictation_audio_dim)
    .bind(preferences.menu_bar_icon_hidden)
    .bind(&preferences.insertion_method)
    .bind(preferences.typing_speed_ms)
    .bind(&preferences.pill_reset_monitor_strategy)
    .bind(preferences.always_request_admin_on_startup)
    .bind(preferences.start_minimized)
    .bind(&preferences.pill_placement)
    .bind(preferences.hands_free_delay_ms)
    .bind(preferences.in_dictation_style_switching_enabled)
    .bind(&preferences.pill_locate_gesture_modifier)
    .bind(preferences.hallucination_filter_enabled)
    .bind(preferences.fast_style_short_dictations_enabled)
    .bind(&preferences.local_style_profiles)
    .bind(preferences.review_before_insert)
    .bind(&preferences.agent_enabled_tools)
    .bind(preferences.agent_max_iterations)
    .bind(preferences.agent_permission_timeout_ms)
    .bind(preferences.spoken_commands_enabled)
    .bind(preferences.auto_learn_dictionary_enabled)
    .bind(preferences.auto_learn_from_edits_enabled)
    .bind(preferences.eleven_labs_keyterms_enabled)
    .bind(&preferences.expansion_flags)
    .bind(&preferences.update_channel)
    .bind(preferences.keep_microphone_ready)
    .bind(preferences.microphone_preroll_seconds)
    .bind(preferences.microphone_linger_ms)
    .bind(preferences.voice_activation_enabled)
    .bind(&preferences.voice_activation_start_phrase)
    .bind(&preferences.voice_activation_stop_phrase)
    .bind(&preferences.voice_activation_sensitivity)
    .bind(preferences.voice_activation_visual_feedback)
    .bind(preferences.voice_activation_audible_feedback)
    .bind(preferences.voice_activation_retain_samples)
    .bind(&preferences.voice_activation_samples)
    .bind(&preferences.pill_loading_indicator)
    .bind(preferences.pill_boundary_deformation)
    .fetch_all(&pool)
    .await?;

    // An upsert always returns its row, so the fallback is unreachable; it
    // exists so this cannot silently start handing back the caller's input
    // again, which is the bug RETURNING was added to remove.
    Ok(rows
        .pop()
        .map(user_preferences_from_row)
        .unwrap_or_else(|| preferences.clone()))
}

pub async fn fetch_user_preferences(
    pool: SqlitePool,
    user_id: &str,
) -> Result<Option<UserPreferences>, sqlx::Error> {
    let row = sqlx::query(&format!(
        "SELECT {}
         FROM user_preferences
         WHERE user_id = ?1
         LIMIT 1",
        user_preferences_column_list(),
    ))
    .bind(user_id)
    .fetch_optional(&pool)
    .await?;

    Ok(row.map(user_preferences_from_row))
}

fn user_preferences_from_row(row: SqliteRow) -> UserPreferences {
    UserPreferences {
        user_id: row.get::<String, _>("user_id"),
        transcription_mode: row
            .try_get::<Option<String>, _>("transcription_mode")
            .unwrap_or(None),
        transcription_api_key_id: row
            .try_get::<Option<String>, _>("transcription_api_key_id")
            .unwrap_or(None),
        transcription_device: row
            .try_get::<Option<String>, _>("transcription_device")
            .unwrap_or(None),
        transcription_model_size: row
            .try_get::<Option<String>, _>("transcription_model_size")
            .unwrap_or(None),
        post_processing_mode: row
            .try_get::<Option<String>, _>("post_processing_mode")
            .unwrap_or(None),
        post_processing_api_key_id: row
            .try_get::<Option<String>, _>("post_processing_api_key_id")
            .unwrap_or(None),
        post_processing_ollama_url: row
            .try_get::<Option<String>, _>("post_processing_ollama_url")
            .unwrap_or(None),
        post_processing_ollama_model: row
            .try_get::<Option<String>, _>("post_processing_ollama_model")
            .unwrap_or(None),
        agent_mode: row
            .try_get::<Option<String>, _>("agent_mode")
            .unwrap_or(None),
        agent_mode_api_key_id: row
            .try_get::<Option<String>, _>("agent_mode_api_key_id")
            .unwrap_or(None),
        openclaw_gateway_url: row
            .try_get::<Option<String>, _>("openclaw_gateway_url")
            .unwrap_or(None),
        openclaw_token: row
            .try_get::<Option<String>, _>("openclaw_token")
            .unwrap_or(None),
        active_tone_id: row
            .try_get::<Option<String>, _>("active_tone_id")
            .unwrap_or(None),
        got_started_at: row
            .try_get::<Option<i64>, _>("got_started_at")
            .unwrap_or(None),
        gpu_enumeration_enabled: row
            .try_get::<i64, _>("gpu_enumeration_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        paste_keybind: row
            .try_get::<Option<String>, _>("paste_keybind")
            .unwrap_or(None),
        last_seen_feature: row
            .try_get::<Option<String>, _>("last_seen_feature")
            .unwrap_or(None),
        language_switch_enabled: row
            .try_get::<i64, _>("language_switch_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        secondary_dictation_language: row
            .try_get::<Option<String>, _>("secondary_dictation_language")
            .unwrap_or(None),
        active_dictation_language: row
            .try_get::<Option<String>, _>("active_dictation_language")
            .unwrap_or(None),
        additional_dictation_languages: deserialize_additional_languages(
            row.try_get::<Option<String>, _>("additional_dictation_languages")
                .unwrap_or(None),
        ),
        preferred_microphone: row
            .try_get::<Option<String>, _>("preferred_microphone")
            .unwrap_or(None),
        ignore_update_dialog: row
            .try_get::<i64, _>("ignore_update_dialog")
            .map(|v| v != 0)
            .unwrap_or(false),
        incognito_mode_enabled: row
            .try_get::<i64, _>("incognito_mode_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        incognito_mode_include_in_stats: row
            .try_get::<i64, _>("incognito_mode_include_in_stats")
            .map(|v| v != 0)
            .unwrap_or(false),
        preserve_audio_on_failure: row
            .try_get::<i64, _>("preserve_audio_on_failure")
            .map(|v| v != 0)
            .unwrap_or(true),
        dictation_limit_minutes: row
            .try_get::<i64, _>("dictation_limit_minutes")
            .unwrap_or(DEFAULT_DICTATION_LIMIT_MINUTES),
        dictation_pill_visibility: row
            .try_get::<String, _>("dictation_pill_visibility")
            .unwrap_or_else(|_| "while_active".to_string()),
        use_new_backend: row
            .try_get::<i64, _>("use_new_backend")
            .map(|v| v != 0)
            .unwrap_or(false),
        realtime_output_enabled: row
            .try_get::<i64, _>("realtime_output_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        remote_output_enabled: row
            .try_get::<i64, _>("remote_output_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        remote_target_device_id: row
            .try_get::<Option<String>, _>("remote_target_device_id")
            .unwrap_or(None),
        remote_receiver_port: row
            .try_get::<Option<i64>, _>("remote_receiver_port")
            .unwrap_or(None),
        remote_receiver_auto_start: row
            .try_get::<i64, _>("remote_receiver_auto_start")
            .map(|v| v != 0)
            .unwrap_or(false),
        dictation_audio_dim: row.try_get::<f64, _>("dictation_audio_dim").unwrap_or(1.0),
        menu_bar_icon_hidden: row
            .try_get::<i64, _>("menu_bar_icon_hidden")
            .map(|v| v != 0)
            .unwrap_or(false),
        insertion_method: row
            .try_get::<Option<String>, _>("insertion_method")
            .unwrap_or(None),
        typing_speed_ms: row
            .try_get::<Option<i64>, _>("typing_speed_ms")
            .unwrap_or(None),
        pill_reset_monitor_strategy: row
            .try_get::<String, _>("pill_reset_monitor_strategy")
            .unwrap_or_else(|_| "current".to_string()),
        always_request_admin_on_startup: row
            .try_get::<i64, _>("always_request_admin_on_startup")
            .map(|v| v != 0)
            .unwrap_or(false),
        start_minimized: row
            .try_get::<i64, _>("start_minimized")
            .map(|v| v != 0)
            .unwrap_or(false),
        pill_placement: row
            .try_get::<String, _>("pill_placement")
            .unwrap_or_else(|_| "bottom".to_string()),
        hands_free_delay_ms: row
            .try_get::<Option<i64>, _>("hands_free_delay_ms")
            .unwrap_or(None),
        in_dictation_style_switching_enabled: row
            .try_get::<i64, _>("in_dictation_style_switching_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        pill_locate_gesture_modifier: row
            .try_get::<String, _>("pill_locate_gesture_modifier")
            .unwrap_or_else(|_| "none".to_string()),
        hallucination_filter_enabled: row
            .try_get::<i64, _>("hallucination_filter_enabled")
            .map(|v| v != 0)
            .unwrap_or(true),
        local_style_profiles: row
            .try_get::<Option<String>, _>("local_style_profiles")
            .unwrap_or(None),
        fast_style_short_dictations_enabled: row
            .try_get::<i64, _>("fast_style_short_dictations_enabled")
            .map(|v| v != 0)
            .unwrap_or(true),
        review_before_insert: row
            .try_get::<Option<i64>, _>("review_before_insert")
            .ok()
            .flatten()
            .map(|v| v != 0),
        agent_enabled_tools: row
            .try_get::<Option<String>, _>("agent_enabled_tools")
            .unwrap_or(None),
        agent_max_iterations: row.try_get::<i64, _>("agent_max_iterations").unwrap_or(20),
        agent_permission_timeout_ms: row
            .try_get::<i64, _>("agent_permission_timeout_ms")
            .unwrap_or(60_000),
        spoken_commands_enabled: row
            .try_get::<i64, _>("spoken_commands_enabled")
            .map(|v| v != 0)
            .unwrap_or(true),
        auto_learn_dictionary_enabled: row
            .try_get::<i64, _>("auto_learn_dictionary_enabled")
            .map(|v| v != 0)
            .unwrap_or(true),
        auto_learn_from_edits_enabled: row
            .try_get::<i64, _>("auto_learn_from_edits_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        eleven_labs_keyterms_enabled: row
            .try_get::<i64, _>("eleven_labs_keyterms_enabled")
            .map(|v| v != 0)
            .unwrap_or(false),
        expansion_flags: row
            .try_get::<String, _>("expansion_flags")
            .unwrap_or_else(|_| "{}".to_string()),
        update_channel: row
            .try_get::<String, _>("update_channel")
            .unwrap_or_else(|_| "stable".to_string()),
        // A row written before migration 096 has no such column at all, which
        // `try_get` reports as an error; the defaults below are the same values
        // the migration would have filled in.
        keep_microphone_ready: row
            .try_get::<i64, _>("keep_microphone_ready")
            .map(|v| v != 0)
            .unwrap_or(false),
        microphone_preroll_seconds: row
            .try_get::<f64, _>("microphone_preroll_seconds")
            .unwrap_or(0.5),
        microphone_linger_ms: row.try_get::<i64, _>("microphone_linger_ms").unwrap_or(0),
        voice_activation_enabled: row
            .try_get::<i64, _>("voice_activation_enabled")
            .map(|value| value != 0)
            .unwrap_or(false),
        voice_activation_start_phrase: row
            .try_get::<Option<String>, _>("voice_activation_start_phrase")
            .unwrap_or(None),
        voice_activation_stop_phrase: row
            .try_get::<Option<String>, _>("voice_activation_stop_phrase")
            .unwrap_or(None),
        voice_activation_sensitivity: row
            .try_get::<String, _>("voice_activation_sensitivity")
            .unwrap_or_else(|_| "balanced".to_string()),
        voice_activation_visual_feedback: row
            .try_get::<i64, _>("voice_activation_visual_feedback")
            .map(|value| value != 0)
            .unwrap_or(true),
        voice_activation_audible_feedback: row
            .try_get::<i64, _>("voice_activation_audible_feedback")
            .map(|value| value != 0)
            .unwrap_or(true),
        voice_activation_retain_samples: row
            .try_get::<i64, _>("voice_activation_retain_samples")
            .map(|value| value != 0)
            .unwrap_or(true),
        voice_activation_samples: row
            .try_get::<String, _>("voice_activation_samples")
            .unwrap_or_else(|_| "[]".to_string()),
        pill_loading_indicator: row
            .try_get::<String, _>("pill_loading_indicator")
            .map(|v| crate::domain::normalize_pill_loading_indicator(&v).to_string())
            .unwrap_or_else(|_| "verbatim".to_string()),
        // A row written before the column existed, or read through a query that does
        // not select it, keeps the feature rather than silently losing it.
        pill_boundary_deformation: row
            .try_get::<bool, _>("pill_boundary_deformation")
            .unwrap_or(true),
    }
}

pub async fn clear_missing_active_tones(pool: SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE user_preferences
         SET active_tone_id = NULL
         WHERE active_tone_id IS NOT NULL
           AND active_tone_id NOT IN (SELECT id FROM tones)",
    )
    .execute(&pool)
    .await?;

    Ok(())
}

pub const LOCAL_USER_ID: &str = "local-user-id";

pub async fn fetch_transcription_mode(pool: SqlitePool) -> Result<Option<String>, sqlx::Error> {
    let row: Option<Option<String>> = sqlx::query_scalar(
        "SELECT transcription_mode FROM user_preferences WHERE user_id = ?1 LIMIT 1",
    )
    .bind(LOCAL_USER_ID)
    .fetch_optional(&pool)
    .await?;

    Ok(row.flatten())
}

/// The two preferences that decide where a person gets into the app.
///
/// Both are read together because the startup decision needs both: asking for a
/// hidden dashboard while the tray icon is hidden as well would leave the
/// process with nothing to open.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StartupSurfacePreferences {
    pub start_minimized: bool,
    pub tray_icon_hidden: bool,
}

/// Reads the startup visibility preferences for the native startup path.
///
/// The window's first show happens before the renderer has loaded, so the
/// startup decision cannot wait for the frontend to hydrate the store. A
/// database with no preferences row yet, which is every first launch, has
/// nobody who chose to hide the dashboard, so the absent row reads as off.
pub async fn fetch_startup_surface_preferences(
    pool: SqlitePool,
) -> Result<StartupSurfacePreferences, sqlx::Error> {
    let row: Option<(i64, i64)> = sqlx::query_as(
        "SELECT start_minimized, menu_bar_icon_hidden FROM user_preferences WHERE user_id = ?1 LIMIT 1",
    )
    .bind(LOCAL_USER_ID)
    .fetch_optional(&pool)
    .await?;

    Ok(row.map_or_else(
        StartupSurfacePreferences::default,
        |(minimized, tray_hidden)| StartupSurfacePreferences {
            start_minimized: minimized != 0,
            tray_icon_hidden: tray_hidden != 0,
        },
    ))
}

/// Single-column write path that owns `expansion_flags`.
///
/// `upsert_user_preferences` deliberately preserves the stored value on
/// conflict (`expansion_flags = expansion_flags`), so every flag mutation
/// must go through this statement — never through a full-row upsert, which
/// would let a stale preferences snapshot overwrite concurrent flag changes.
pub fn expansion_flags_update_sql() -> &'static str {
    "UPDATE user_preferences SET expansion_flags = ?1 WHERE user_id = ?2"
}

pub async fn set_expansion_flags(pool: SqlitePool, flags: &str) -> Result<(), sqlx::Error> {
    sqlx::query(expansion_flags_update_sql())
        .bind(flags)
        .bind(LOCAL_USER_ID)
        .execute(&pool)
        .await?;
    Ok(())
}

/// Compare and update the owned flag column in one SQLite statement.
/// RETURNING gives the winning row, without a second, potentially stale read.
pub fn expansion_flags_compare_set_sql() -> &'static str {
    "UPDATE user_preferences SET expansion_flags = ?1
     WHERE user_id = ?3 AND COALESCE(expansion_flags, '{}') = ?2
     RETURNING *"
}

pub async fn compare_set_expansion_flags(
    pool: SqlitePool,
    expected: &str,
    flags: &str,
) -> Result<Option<UserPreferences>, sqlx::Error> {
    // The primary key bounds this to one row. Drain RETURNING through completion
    // before reporting success, including any final statement error.
    let mut rows = sqlx::query(expansion_flags_compare_set_sql())
        .bind(flags)
        .bind(expected)
        .bind(LOCAL_USER_ID)
        .fetch_all(&pool)
        .await?;
    Ok(rows.pop().map(user_preferences_from_row))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn migrated_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect to in-memory database");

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

        pool
    }

    #[tokio::test]
    async fn voice_activation_fields_round_trip_through_storage() {
        let pool = migrated_pool().await;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "voice-activation-user",
            "voiceActivationEnabled": true,
            "voiceActivationStartPhrase": "hey maus",
            "voiceActivationStopPhrase": "stop listening",
            "voiceActivationSensitivity": "high",
            "voiceActivationVisualFeedback": false,
            "voiceActivationAudibleFeedback": false,
            "voiceActivationRetainSamples": false,
            "voiceActivationSamples": "[{\"id\":\"a\",\"kind\":\"start\",\"durationMs\":900,\"createdAt\":1}]",
        }))
        .expect("deserialize preferences");

        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save preferences");
        let loaded = fetch_user_preferences(pool, "voice-activation-user")
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");

        assert!(loaded.voice_activation_enabled);
        assert_eq!(
            loaded.voice_activation_start_phrase.as_deref(),
            Some("hey maus")
        );
        assert_eq!(
            loaded.voice_activation_stop_phrase.as_deref(),
            Some("stop listening")
        );
        assert_eq!(loaded.voice_activation_sensitivity, "high");
        assert!(!loaded.voice_activation_visual_feedback);
        assert!(!loaded.voice_activation_audible_feedback);
        assert!(!loaded.voice_activation_retain_samples);
        assert!(loaded.voice_activation_samples.contains("\"start\""));
    }

    #[tokio::test]
    async fn voice_activation_migration_upgrades_an_existing_row_to_inert_defaults() {
        // An upgrade keeps the user's row and gives the new columns their
        // defaults. The feature stays off, and no phrase or sample is invented.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect to in-memory database");
        let mut voice_seen = false;
        for migration in crate::db::migrations() {
            if migration.sql == crate::db::VOICE_ACTIVATION_MIGRATION_SQL {
                voice_seen = true;
                continue;
            }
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
        assert!(
            voice_seen,
            "the voice activation migration must be in the list"
        );
        sqlx::query("INSERT INTO user_preferences (user_id) VALUES ('upgrade-user')")
            .execute(&pool)
            .await
            .expect("insert a pre-upgrade preferences row");

        sqlx::raw_sql(crate::db::VOICE_ACTIVATION_MIGRATION_SQL)
            .execute(&pool)
            .await
            .expect("apply the voice activation migration to an existing row");

        let loaded = fetch_user_preferences(pool, "upgrade-user")
            .await
            .expect("load preferences after upgrade")
            .expect("the existing row must survive the upgrade");
        assert!(!loaded.voice_activation_enabled);
        assert_eq!(loaded.voice_activation_start_phrase, None);
        assert_eq!(loaded.voice_activation_stop_phrase, None);
        assert_eq!(loaded.voice_activation_sensitivity, "balanced");
        assert!(loaded.voice_activation_visual_feedback);
        assert!(loaded.voice_activation_audible_feedback);
        assert!(loaded.voice_activation_retain_samples);
        assert_eq!(loaded.voice_activation_samples, "[]");
    }

    #[tokio::test]
    async fn clearing_a_voice_activation_phrase_persists_null_not_the_old_phrase() {
        // An explicit clear must read back as absent. A write that skipped the
        // column would leave the previous phrase in place on the next launch.
        let pool = migrated_pool().await;
        let mut preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "clear-phrase-user",
            "voiceActivationStartPhrase": "hey maus",
        }))
        .expect("deserialize preferences");
        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save the phrase");
        preferences.voice_activation_start_phrase = None;
        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save the cleared phrase");

        let loaded = fetch_user_preferences(pool, "clear-phrase-user")
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");
        assert_eq!(loaded.voice_activation_start_phrase, None);
    }

    #[tokio::test]
    async fn eleven_labs_keyterms_enabled_round_trips_through_storage() {
        let pool = migrated_pool().await;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "keyterms-user",
            "elevenLabsKeytermsEnabled": true,
        }))
        .expect("deserialize preferences");

        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save preferences");
        let loaded = fetch_user_preferences(pool, "keyterms-user")
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");

        assert!(loaded.eleven_labs_keyterms_enabled);
    }

    /// Migration 106 on a database that already holds a user's row. A row written
    /// before the column existed must read back with the feature on, which is the
    /// default every older client relied on, and an explicit "off" written after the
    /// upgrade must persist as written rather than being reset by the column default.
    #[tokio::test]
    async fn boundary_deformation_upgrade_keeps_existing_rows_on_and_round_trips_off() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect to in-memory database");
        let (before, after): (Vec<_>, Vec<_>) = crate::db::migrations()
            .into_iter()
            .partition(|migration| migration.version < 106);
        for migration in before {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("apply migration {}: {error}", migration.version));
        }
        sqlx::query("INSERT INTO user_preferences (user_id) VALUES ('upgrade-user')")
            .execute(&pool)
            .await
            .expect("write a row before the column exists");
        for migration in after {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("apply migration {}: {error}", migration.version));
        }

        let existing = fetch_user_preferences(pool.clone(), "upgrade-user")
            .await
            .expect("load the upgraded row")
            .expect("the pre-upgrade row must still exist");
        assert!(
            existing.pill_boundary_deformation,
            "a row written before migration 106 keeps the feature on"
        );

        let off: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "upgrade-user",
            "pillBoundaryDeformation": false,
        }))
        .expect("deserialize preferences");
        upsert_user_preferences(pool.clone(), &off)
            .await
            .expect("save the off choice");
        let reloaded = fetch_user_preferences(pool, "upgrade-user")
            .await
            .expect("reload")
            .expect("saved preferences must exist");
        assert!(
            !reloaded.pill_boundary_deformation,
            "an explicit off written after the upgrade reads back off"
        );
    }

    /// Both pill appearance choices survive a relaunch.
    ///
    /// A running app reads its preferences from the database at boot, so the
    /// reload here reopens the same file on a fresh connection, the way a
    /// restart would. The two fields are the Appearance pill settings: the
    /// boundary deformation toggle and the loading indicator.
    #[tokio::test]
    async fn pill_appearance_choices_survive_a_relaunch() {
        let path = std::env::temp_dir().join(format!(
            "maus-preferences-reload-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        let url = format!("sqlite://{}?mode=rwc", path.display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .expect("open the preferences database");
        for migration in crate::db::migrations() {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| {
                    panic!("apply migration {}: {error}", migration.version)
                });
        }
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "relaunch-user",
            "pillBoundaryDeformation": false,
            "pillLoadingIndicator": "circular-only",
        }))
        .expect("deserialize preferences");
        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save the appearance choices");
        pool.close().await;

        let relaunched = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .expect("reopen the preferences database");
        let loaded = fetch_user_preferences(relaunched.clone(), "relaunch-user")
            .await
            .expect("load preferences after the relaunch")
            .expect("saved preferences must exist");
        assert!(
            !loaded.pill_boundary_deformation,
            "the boundary toggle reads back off after a relaunch"
        );
        assert_eq!(
            loaded.pill_loading_indicator, "circular-only",
            "the loading indicator reads back after a relaunch"
        );
        relaunched.close().await;
        let _ = std::fs::remove_file(&path);
    }

    /// A per-style override survives a save and a reload.
    ///
    /// The column is nullable, so a profile set on one style and left alone on
    /// the rest has to come back as that same object rather than as a default
    /// or an empty string, which the engine would read as a profile for no
    /// style at all.
    #[tokio::test]
    async fn local_style_profiles_round_trip_through_storage() {
        let pool = migrated_pool().await;
        let profiles = r#"{"default":{"formality":"formal"},"email":{"formality":"casual"}}"#;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "local-style-user",
            "localStyleProfiles": profiles,
        }))
        .expect("deserialize preferences");

        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save preferences");
        let loaded = fetch_user_preferences(pool, "local-style-user")
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");

        assert_eq!(loaded.local_style_profiles.as_deref(), Some(profiles));
    }

    /// The three keep-ready fields survive a save and a reload.
    ///
    /// A review asked whether they are silently dropped on write, because the
    /// TS types and the native model disagreed at the time it looked. They are
    /// not: all three are in the model, migration 096, the column list, the
    /// `bind`s and the row read. This pins that end to end so the question
    /// cannot be reopened from a partial read of the mapping. It is the same
    /// shape as the keyterms round-trip above, which was added for the same
    /// reason.
    #[tokio::test]
    async fn keep_microphone_ready_fields_round_trip_through_storage() {
        let pool = migrated_pool().await;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": "keep-ready-user",
            "keepMicrophoneReady": true,
            "microphonePrerollSeconds": 1.25,
            "microphoneLingerMs": 30_000,
        }))
        .expect("deserialize preferences");

        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save preferences");
        let loaded = fetch_user_preferences(pool, "keep-ready-user")
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");

        // The values, not just the presence: a column that exists and is never
        // written would pass an `is_some` check and still lose the setting.
        assert!(loaded.keep_microphone_ready);
        assert!((loaded.microphone_preroll_seconds - 1.25).abs() < f64::EPSILON);
        assert_eq!(loaded.microphone_linger_ms, 30_000);
    }

    #[tokio::test]
    async fn stale_preferences_upsert_preserves_dedicated_flag_updates() {
        let pool = migrated_pool().await;
        let mut stale: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": LOCAL_USER_ID,
            "expansionFlags": "{}",
        }))
        .expect("deserialize preferences");
        upsert_user_preferences(pool.clone(), &stale)
            .await
            .expect("seed preferences");

        let flags = r#"{"localApiEnabled":true}"#;
        set_expansion_flags(pool.clone(), flags)
            .await
            .expect("save flags through their dedicated path");
        stale.ignore_update_dialog = true;
        let saved = upsert_user_preferences(pool.clone(), &stale)
            .await
            .expect("save an unrelated preference from a stale snapshot");

        let loaded = fetch_user_preferences(pool, LOCAL_USER_ID)
            .await
            .expect("load preferences")
            .expect("preferences exist");
        assert_eq!(loaded.expansion_flags, flags);
        assert!(loaded.ignore_update_dialog);
        // The row on disk is only half the contract: this command hands its
        // result straight back to the frontend, so a caller that received
        // the stale snapshot would keep rendering flags the database has
        // already moved on from.
        assert_eq!(saved.expansion_flags, flags);
        assert!(saved.ignore_update_dialog);
    }

    /// The `.bind()` chain cannot be generated from a column list, so this is
    /// what holds it to one.
    ///
    /// It runs the real statement against a real database and round-trips a
    /// value whose every field is distinct, which is a binding contract
    /// rather than a source-text guess. A column added to the list without a
    /// bind lands NULL, two binds swapped put each value in the other's
    /// column, and a bind left off the end writes nothing. Counting `.bind(`
    /// in this file's own source caught only the first of those, and it also
    /// failed on a `.bind(` inside a comment while passing on a bind written
    /// in the wrong order.
    #[tokio::test]
    async fn upsert_binds_every_column() {
        let pool = migrated_pool().await;

        // The list is what every statement is generated from, so it has to
        // name exactly the columns the schema has. Order is not compared:
        // the table's physical order is the order the migrations appended
        // columns in, and the list groups them by concern. The order that
        // actually has to hold is the bind order, which the round-trip below
        // checks.
        let mut schema_columns: Vec<String> =
            sqlx::query("SELECT name FROM pragma_table_info('user_preferences')")
                .fetch_all(&pool)
                .await
                .expect("read the user_preferences schema")
                .into_iter()
                .map(|row| row.get::<String, _>("name"))
                .collect();
        schema_columns.sort();
        let mut listed_columns: Vec<String> = USER_PREFERENCES_COLUMNS
            .iter()
            .map(|c| c.to_string())
            .collect();
        listed_columns.sort();
        assert_eq!(
            schema_columns, listed_columns,
            "the column list has drifted from the schema the SQL is generated for"
        );
        assert_eq!(
            user_preferences_placeholder_list().split(", ").count(),
            USER_PREFERENCES_COLUMNS.len(),
        );
        assert_eq!(
            user_preferences_conflict_assignments()
                .split(",\n            ")
                .count(),
            USER_PREFERENCES_COLUMNS.len() - 1,
            "every column but the conflict key is assigned",
        );

        // A `json!` literal this wide exceeds the macro's recursion limit,
        // so the value is parsed from text. Every field carries a distinct
        // value, which is what makes a bind in the wrong column visible.
        //
        // The three microphone fields carry values that differ from their
        // defaults for that same reason: they existed in TypeScript and in the
        // UI but nowhere in this struct, and a default-valued field here would
        // let the same omission pass again.
        let preferences: UserPreferences = serde_json::from_str(
            r#"{
                "userId": "v0",
                "transcriptionMode": "v1",
                "transcriptionApiKeyId": "v2",
                "transcriptionDevice": "v3",
                "transcriptionModelSize": "v4",
                "postProcessingMode": "v5",
                "postProcessingApiKeyId": "v6",
                "postProcessingOllamaUrl": "v7",
                "postProcessingOllamaModel": "v8",
                "agentMode": "v9",
                "agentModeApiKeyId": "v10",
                "openclawGatewayUrl": "v11",
                "openclawToken": "v12",
                "activeToneId": "v13",
                "gotStartedAt": 1014,
                "gpuEnumerationEnabled": true,
                "pasteKeybind": "v16",
                "lastSeenFeature": "v17",
                "languageSwitchEnabled": false,
                "secondaryDictationLanguage": "v19",
                "activeDictationLanguage": "v20",
                "additionalDictationLanguages": ["lang-21"],
                "preferredMicrophone": "v22",
                "ignoreUpdateDialog": true,
                "incognitoModeEnabled": false,
                "incognitoModeIncludeInStats": true,
                "preserveAudioOnFailure": false,
                "dictationLimitMinutes": 1027,
                "dictationPillVisibility": "v28",
                "useNewBackend": true,
                "realtimeOutputEnabled": false,
                "remoteOutputEnabled": true,
                "remoteTargetDeviceId": "v32",
                "remoteReceiverPort": 1033,
                "remoteReceiverAutoStart": false,
                "dictationAudioDim": 36.5,
                "menuBarIconHidden": true,
                "insertionMethod": "v37",
                "typingSpeedMs": 1038,
                "pillResetMonitorStrategy": "v39",
                "alwaysRequestAdminOnStartup": false,
                "expansionFlags": "v41",
                "pillPlacement": "v42",
                "handsFreeDelayMs": 1043,
                "inDictationStyleSwitchingEnabled": true,
                "pillLocateGestureModifier": "alt",
                "hallucinationFilterEnabled": false,
                "fastStyleShortDictationsEnabled": true,
                "reviewBeforeInsert": true,
                "agentEnabledTools": "v47",
                "agentMaxIterations": 1048,
                "agentPermissionTimeoutMs": 1049,
                "spokenCommandsEnabled": true,
                "autoLearnDictionaryEnabled": false,
                "autoLearnFromEditsEnabled": true,
                "elevenLabsKeytermsEnabled": false,
                "updateChannel": "v54",
                "keepMicrophoneReady": true,
                "microphonePrerollSeconds": 37.25,
                "microphoneLingerMs": 5000,
                "startMinimized": true,
                "pillLoadingIndicator": "circular"
            }"#,
        )
        .expect("deserialize a fully populated preferences value");
        let expected = serde_json::to_value(&preferences).expect("serialize the input");

        let saved = upsert_user_preferences(pool, &preferences)
            .await
            .expect("save every column");

        assert_eq!(
            serde_json::to_value(&saved).expect("serialize the saved row"),
            expected,
            "a column was left unbound or bound to the wrong value"
        );
    }

    /// The startup preferences survive a save and a reload.
    ///
    /// Named separately from the wide round-trip because they are read by the
    /// native startup path rather than the renderer: a column that exists but
    /// is never bound would leave the reader reporting the default for a user
    /// who turned a switch on, and the dashboard would appear on every launch
    /// while the settings row said otherwise.
    #[tokio::test]
    async fn startup_surface_preferences_round_trip_through_storage() {
        let pool = migrated_pool().await;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": LOCAL_USER_ID,
            "startMinimized": true,
            "menuBarIconHidden": true,
        }))
        .expect("deserialize preferences");

        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("save preferences");

        let read = fetch_startup_surface_preferences(pool.clone())
            .await
            .expect("read the startup preferences");
        assert_eq!(
            read,
            StartupSurfacePreferences {
                start_minimized: true,
                tray_icon_hidden: true,
            }
        );
        let loaded = fetch_user_preferences(pool, LOCAL_USER_ID)
            .await
            .expect("load preferences")
            .expect("saved preferences must exist");
        assert!(loaded.start_minimized);
        assert!(loaded.menu_bar_icon_hidden);
    }

    /// A database with no preferences row launches with the dashboard shown and
    /// the tray icon visible, which is what an untouched install does.
    #[tokio::test]
    async fn startup_surface_preferences_read_as_off_before_any_are_saved() {
        let pool = migrated_pool().await;
        assert_eq!(
            fetch_startup_surface_preferences(pool)
                .await
                .expect("read preferences"),
            StartupSurfacePreferences::default()
        );
    }

    /// The stored values, not the defaults, are what the startup path reads.
    #[tokio::test]
    async fn startup_surface_preferences_follow_the_latest_saved_values() {
        let pool = migrated_pool().await;
        for (minimized, tray_hidden) in [(true, false), (false, true), (true, true)] {
            let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
                "userId": LOCAL_USER_ID,
                "startMinimized": minimized,
                "menuBarIconHidden": tray_hidden,
            }))
            .expect("deserialize preferences");
            upsert_user_preferences(pool.clone(), &preferences)
                .await
                .expect("save preferences");
            assert_eq!(
                fetch_startup_surface_preferences(pool.clone())
                    .await
                    .expect("read the startup preferences"),
                StartupSurfacePreferences {
                    start_minimized: minimized,
                    tray_icon_hidden: tray_hidden,
                },
                "a saved switch position must be the one the next launch reads"
            );
        }
    }

    /// A row that predates migration 102 keeps launching with the dashboard
    /// shown, and the column is filled by the migration rather than left NULL.
    #[tokio::test]
    async fn a_pre_migration_row_starts_with_the_dashboard_shown() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect to in-memory database");

        let migrations = crate::db::migrations();
        for migration in migrations.iter().filter(|m| m.version < 102) {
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

        sqlx::query("INSERT INTO user_preferences (user_id) VALUES (?1)")
            .bind(LOCAL_USER_ID)
            .execute(&pool)
            .await
            .expect("seed a row at the previous schema");

        let migration = migrations
            .iter()
            .find(|m| m.version == 102)
            .expect("migration 102 is registered");
        sqlx::raw_sql(migration.sql)
            .execute(&pool)
            .await
            .expect("apply the startup preference migration");

        let stored: i64 =
            sqlx::query_scalar("SELECT start_minimized FROM user_preferences WHERE user_id = ?1")
                .bind(LOCAL_USER_ID)
                .fetch_one(&pool)
                .await
                .expect("read the new column");
        assert_eq!(stored, 0, "the column default has to fill existing rows");
        assert!(
            !fetch_startup_surface_preferences(pool)
                .await
                .expect("read preferences")
                .start_minimized
        );
    }

    #[test]
    fn expansion_flags_update_sql_targets_only_the_flag_column() {
        let sql = expansion_flags_update_sql();
        assert!(sql.contains("SET expansion_flags = ?1"));
        assert!(sql.contains("WHERE user_id = ?2"));
        assert!(!sql.contains("excluded."));
    }

    #[tokio::test]
    async fn flag_compare_set_rejects_stale_writers_and_returns_the_winning_row() {
        let pool = migrated_pool().await;
        let preferences: UserPreferences = serde_json::from_value(serde_json::json!({
            "userId": LOCAL_USER_ID,
            "expansionFlags": "{}",
        }))
        .expect("deserialize preferences");
        upsert_user_preferences(pool.clone(), &preferences)
            .await
            .expect("seed preferences");
        let first = r#"{"localApiEnabled":true}"#;
        let second = r#"{"localApiEnabled":true,"meetingNotesEnabled":true}"#;
        let saved = compare_set_expansion_flags(pool.clone(), "{}", first)
            .await
            .expect("compare and update")
            .expect("first writer wins");
        assert_eq!(saved.expansion_flags, first);
        assert!(compare_set_expansion_flags(pool.clone(), "{}", second)
            .await
            .expect("compare stale writer")
            .is_none());
        let saved = compare_set_expansion_flags(pool.clone(), first, second)
            .await
            .expect("retry current writer")
            .expect("retry wins");
        assert_eq!(saved.expansion_flags, second);
        assert_eq!(saved.user_id, LOCAL_USER_ID);
    }
}
