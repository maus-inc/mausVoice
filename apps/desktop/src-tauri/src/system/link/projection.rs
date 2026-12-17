//! Projection of incoming Link sync records into desktop tables.
//!
//! Every function validates the payload before it touches a table. A rejected
//! record leaves the table unchanged and stays queued on the phone. The caller
//! wraps the batch in `link_sync_suppress`, so these writes do not echo back
//! through the desktop capture triggers.

use serde_json::Value;
use sqlx::{Sqlite, Transaction};

use crate::db::preferences_queries::LOCAL_USER_ID;

use super::protocol::{SyncGroupId, SyncRecord};

const MAX_TEXT: usize = 100_000;
const MAX_SHORT: usize = 2_000;

pub async fn apply(tx: &mut Transaction<'_, Sqlite>, record: &SyncRecord) -> Result<bool, String> {
    match record.group_id {
        SyncGroupId::Profile => project_profile(tx, record).await,
        SyncGroupId::Preferences => project_preferences(tx, record).await,
        SyncGroupId::Providers => project_provider(tx, record).await,
        SyncGroupId::Styles => project_style(tx, record).await,
        SyncGroupId::History => project_history(tx, record).await,
        SyncGroupId::Chat => project_chat(tx, record).await,
        SyncGroupId::Usage => project_usage(tx, record).await,
        SyncGroupId::Targets => project_target(tx, record).await,
        SyncGroupId::Agent => project_agent(tx, record).await,
        SyncGroupId::Dictionary | SyncGroupId::Replacements => Ok(true),
    }
}

async fn project_profile(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let Some(name) = short_text(payload, "name").filter(|value| !value.is_empty()) else {
        return Ok(false);
    };
    let bio = optional_text(payload, "bio", MAX_TEXT);
    let bio_present = i64::from(bio.is_some());
    sqlx::query(
        "INSERT INTO user_profiles (
            id, name, bio, preferred_language, company, title, styling_mode,
            selected_tone_id, active_tone_ids, onboarded, created_at, onboarded_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            bio = CASE WHEN ?10 = 1 THEN excluded.bio ELSE bio END,
            preferred_language = COALESCE(excluded.preferred_language, preferred_language),
            company = COALESCE(excluded.company, company),
            title = COALESCE(excluded.title, title),
            styling_mode = COALESCE(excluded.styling_mode, styling_mode),
            selected_tone_id = COALESCE(excluded.selected_tone_id, selected_tone_id),
            active_tone_ids = COALESCE(excluded.active_tone_ids, active_tone_ids)",
    )
    .bind(LOCAL_USER_ID)
    .bind(name)
    .bind(bio.unwrap_or_default())
    .bind(non_empty_opt(payload, "preferredLanguage"))
    .bind(non_empty_opt(payload, "company"))
    .bind(non_empty_opt(payload, "title"))
    .bind(non_empty_opt(payload, "stylingMode"))
    .bind(non_empty_opt(payload, "selectedToneId"))
    .bind(non_empty_opt(payload, "activeToneIds"))
    .bind(bio_present)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_preferences(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    sqlx::query(
        "INSERT INTO user_preferences (user_id) VALUES (?1)
         ON CONFLICT(user_id) DO NOTHING",
    )
    .bind(LOCAL_USER_ID)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    sqlx::query(
        "UPDATE user_preferences SET
            transcription_mode = COALESCE(?2, transcription_mode),
            transcription_model_size = COALESCE(?3, transcription_model_size),
            post_processing_mode = COALESCE(?4, post_processing_mode),
            active_tone_id = COALESCE(?5, active_tone_id),
            language_switch_enabled = COALESCE(?6, language_switch_enabled),
            secondary_dictation_language = COALESCE(?7, secondary_dictation_language),
            active_dictation_language = COALESCE(?8, active_dictation_language),
            additional_dictation_languages = COALESCE(?9, additional_dictation_languages),
            incognito_mode_enabled = COALESCE(?10, incognito_mode_enabled),
            incognito_mode_include_in_stats = COALESCE(?11, incognito_mode_include_in_stats),
            review_before_insert = COALESCE(?12, review_before_insert),
            spoken_commands_enabled = COALESCE(?13, spoken_commands_enabled),
            auto_learn_dictionary_enabled = COALESCE(?14, auto_learn_dictionary_enabled),
            auto_learn_from_edits_enabled = COALESCE(?15, auto_learn_from_edits_enabled),
            expansion_flags = COALESCE(?16, expansion_flags)
         WHERE user_id = ?1",
    )
    .bind(LOCAL_USER_ID)
    .bind(short_opt(payload, "transcriptionMode"))
    .bind(short_opt(payload, "transcriptionModelSize"))
    .bind(short_opt(payload, "postProcessingMode"))
    .bind(short_opt(payload, "activeToneId"))
    .bind(bool_opt(payload, "languageSwitchEnabled"))
    .bind(short_opt(payload, "secondaryDictationLanguage"))
    .bind(short_opt(payload, "activeDictationLanguage"))
    .bind(short_opt(payload, "additionalDictationLanguages"))
    .bind(bool_opt(payload, "incognitoModeEnabled"))
    .bind(bool_opt(payload, "incognitoModeIncludeInStats"))
    .bind(bool_opt(payload, "reviewBeforeInsert"))
    .bind(bool_opt(payload, "spokenCommandsEnabled"))
    .bind(bool_opt(payload, "autoLearnDictionaryEnabled"))
    .bind(bool_opt(payload, "autoLearnFromEditsEnabled"))
    .bind(short_opt(payload, "expansionFlags"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_provider(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query("DELETE FROM link_provider_profiles WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let (Some(name), Some(provider)) =
        (short_text(payload, "name"), short_text(payload, "provider"))
    else {
        return Ok(false);
    };
    if name.is_empty() || provider.is_empty() {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO link_provider_profiles (
            id, name, provider, transcription_model, post_processing_model,
            openrouter_config, base_url, azure_region, include_v1_path,
            transcription_path, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            provider = excluded.provider,
            transcription_model = excluded.transcription_model,
            post_processing_model = excluded.post_processing_model,
            openrouter_config = excluded.openrouter_config,
            base_url = excluded.base_url,
            azure_region = excluded.azure_region,
            include_v1_path = excluded.include_v1_path,
            transcription_path = excluded.transcription_path,
            updated_at = excluded.updated_at",
    )
    .bind(&record.id)
    .bind(name)
    .bind(provider)
    .bind(short_opt(payload, "transcriptionModel"))
    .bind(short_opt(payload, "postProcessingModel"))
    .bind(short_opt(payload, "openrouterConfig"))
    .bind(short_opt(payload, "baseUrl"))
    .bind(short_opt(payload, "azureRegion"))
    .bind(bool_opt(payload, "includeV1Path"))
    .bind(short_opt(payload, "transcriptionPath"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_style(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query("DELETE FROM tones WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let (Some(name), Some(prompt)) = (
        short_text(payload, "name"),
        short_text(payload, "promptTemplate"),
    ) else {
        return Ok(false);
    };
    if name.is_empty() || prompt.is_empty() {
        return Ok(false);
    }
    let created_at = payload
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    sqlx::query(
        "INSERT INTO tones (
            id, name, prompt_template, created_at, sort_order, category,
            output_length, example_input_output
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            prompt_template = excluded.prompt_template,
            sort_order = excluded.sort_order,
            category = excluded.category,
            output_length = excluded.output_length,
            example_input_output = excluded.example_input_output",
    )
    .bind(&record.id)
    .bind(name)
    .bind(prompt)
    .bind(created_at)
    .bind(
        payload
            .get("sortOrder")
            .and_then(Value::as_i64)
            .unwrap_or(0),
    )
    .bind(short_opt(payload, "category"))
    .bind(short_opt(payload, "outputLength"))
    .bind(short_opt(payload, "exampleInputOutput"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_history(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query("DELETE FROM transcriptions WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let Some(transcript) = optional_text(payload, "transcript", MAX_TEXT) else {
        return Ok(false);
    };
    let timestamp = payload
        .get("timestamp")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    sqlx::query(
        "INSERT INTO transcriptions (
            id, transcript, timestamp, model_size, sanitized_transcript,
            transcription_mode, post_process_mode
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            transcript = excluded.transcript,
            timestamp = excluded.timestamp,
            model_size = COALESCE(excluded.model_size, transcriptions.model_size),
            sanitized_transcript = COALESCE(excluded.sanitized_transcript, transcriptions.sanitized_transcript),
            transcription_mode = COALESCE(excluded.transcription_mode, transcriptions.transcription_mode),
            post_process_mode = COALESCE(excluded.post_process_mode, transcriptions.post_process_mode)",
    )
    .bind(&record.id)
    .bind(transcript)
    .bind(timestamp)
    .bind(short_opt(payload, "modelSize"))
    .bind(optional_text(payload, "sanitizedTranscript", MAX_TEXT))
    .bind(short_opt(payload, "transcriptionMode"))
    .bind(short_opt(payload, "postProcessMode"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_chat(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query("DELETE FROM conversations WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        sqlx::query("DELETE FROM chat_messages WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let record_type = payload
        .get("recordType")
        .and_then(Value::as_str)
        .unwrap_or("message");
    if record_type == "conversation" {
        let Some(title) = short_text(payload, "title") else {
            return Ok(false);
        };
        let created_at = payload
            .get("createdAt")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let updated_at = payload
            .get("updatedAt")
            .and_then(Value::as_i64)
            .unwrap_or(created_at);
        sqlx::query(
            "INSERT INTO conversations (id, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at",
        )
        .bind(&record.id)
        .bind(title)
        .bind(created_at)
        .bind(updated_at)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
        return Ok(true);
    }
    let (Some(conversation_id), Some(role), Some(text)) = (
        short_text(payload, "conversationId"),
        short_text(payload, "role"),
        optional_text(payload, "text", MAX_TEXT),
    ) else {
        return Ok(false);
    };
    if conversation_id.is_empty() || role.is_empty() {
        return Ok(false);
    }
    let created_at = payload
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    sqlx::query(
        "INSERT INTO conversations (id, title, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(id) DO NOTHING",
    )
    .bind(&conversation_id)
    .bind("Phone chat")
    .bind(created_at)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    sqlx::query(
        "INSERT INTO chat_messages (id, conversation_id, role, content, created_at, metadata)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET content = excluded.content, metadata = excluded.metadata",
    )
    .bind(&record.id)
    .bind(conversation_id)
    .bind(role)
    .bind(text)
    .bind(created_at)
    .bind(short_opt(payload, "metadata"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_usage(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let (Some(local_date), Some(word_count), Some(source)) = (
        short_text(payload, "localDate"),
        payload.get("wordCount").and_then(Value::as_i64),
        short_text(payload, "source"),
    ) else {
        return Ok(false);
    };
    if !valid_date(&local_date) || !(0..=9_007_199_254_740_991).contains(&word_count) {
        return Ok(false);
    }
    if source != "live" && source != "backfill" {
        return Ok(false);
    }
    let inserted = sqlx::query(
        "INSERT OR IGNORE INTO daily_word_activity_events (event_id, local_date, word_count, source)
         VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(&record.id)
    .bind(&local_date)
    .bind(word_count)
    .bind(source)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?
    .rows_affected();
    if inserted == 1 {
        sqlx::query(
            "INSERT INTO daily_word_activity (local_date, word_count) VALUES (?1, ?2)
             ON CONFLICT(local_date) DO UPDATE SET word_count = word_count + excluded.word_count",
        )
        .bind(&local_date)
        .bind(word_count)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
    }
    Ok(true)
}

async fn project_target(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query("DELETE FROM link_targets WHERE id = ?1")
            .bind(&record.id)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    let Some(name) = short_text(payload, "name").filter(|value| !value.is_empty()) else {
        return Ok(false);
    };
    let created_at = payload
        .get("createdAt")
        .and_then(Value::as_str)
        .unwrap_or_default();
    sqlx::query(
        "INSERT INTO link_targets (id, name, created_at, tone_id, updated_at)
         VALUES (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            created_at = excluded.created_at,
            tone_id = excluded.tone_id,
            updated_at = excluded.updated_at",
    )
    .bind(&record.id)
    .bind(name)
    .bind(created_at)
    .bind(short_opt(payload, "toneId"))
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

async fn project_agent(
    tx: &mut Transaction<'_, Sqlite>,
    record: &SyncRecord,
) -> Result<bool, String> {
    if record.deleted {
        sqlx::query(
            "UPDATE user_preferences SET agent_mode = NULL,
                agent_max_iterations = 20, agent_permission_timeout_ms = 60000
             WHERE user_id = ?1",
        )
        .bind(LOCAL_USER_ID)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
        return Ok(true);
    }
    let payload = match payload(record) {
        Some(value) => value,
        None => return Ok(false),
    };
    sqlx::query(
        "INSERT INTO user_preferences (user_id) VALUES (?1)
         ON CONFLICT(user_id) DO NOTHING",
    )
    .bind(LOCAL_USER_ID)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    let max_iterations = payload
        .get("agentMaxIterations")
        .and_then(Value::as_i64)
        .map(|value| value.clamp(1, 100));
    let permission_timeout = payload
        .get("agentPermissionTimeoutMs")
        .and_then(Value::as_i64)
        .map(|value| value.clamp(1_000, 600_000));
    sqlx::query(
        "UPDATE user_preferences SET
            agent_mode = COALESCE(?2, agent_mode),
            agent_max_iterations = COALESCE(?3, agent_max_iterations),
            agent_permission_timeout_ms = COALESCE(?4, agent_permission_timeout_ms)
         WHERE user_id = ?1",
    )
    .bind(LOCAL_USER_ID)
    .bind(short_opt(payload, "agentMode"))
    .bind(max_iterations)
    .bind(permission_timeout)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(true)
}

fn payload(record: &SyncRecord) -> Option<&Value> {
    record.payload.as_ref().filter(|value| value.is_object())
}

fn short_text(payload: &Value, key: &str) -> Option<String> {
    optional_text(payload, key, MAX_SHORT)
}

fn short_opt(payload: &Value, key: &str) -> Option<String> {
    short_text(payload, key)
}

fn non_empty_opt(payload: &Value, key: &str) -> Option<String> {
    short_opt(payload, key).filter(|value| !value.is_empty())
}

fn optional_text(payload: &Value, key: &str, max: usize) -> Option<String> {
    let value = payload.get(key)?.as_str()?.trim();
    if value.chars().count() > max {
        return None;
    }
    Some(value.to_string())
}

fn bool_opt(payload: &Value, key: &str) -> Option<i64> {
    payload
        .get(key)
        .and_then(Value::as_bool)
        .map(|value| value as i64)
}

fn valid_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

fn db_error(error: sqlx::Error) -> String {
    format!("Link projection error: {error}")
}
