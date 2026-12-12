//! Durable state for the Link v2 host.
//!
//! Device credentials are encrypted with the same per-machine protected
//! storage used for provider API keys. The plaintext secret exists only in the
//! pairing response and in memory while a session proof is verified.

use sqlx::{Row, SqlitePool, Transaction};

use super::protocol::{LinkCapability, SyncGroupId, SyncRecord};
use crate::db::term_queries;
use crate::domain::Term;
use crate::system::crypto::{protect_api_key, reveal_api_key};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkDevice {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub credential_id: String,
    pub scopes: Vec<LinkCapability>,
    pub paired_at: String,
    pub last_seen_at: Option<String>,
    pub revoked_at: Option<String>,
}

impl LinkDevice {
    pub fn is_active(&self) -> bool {
        self.revoked_at.is_none()
    }

    pub fn has(&self, capability: LinkCapability) -> bool {
        self.scopes.contains(&capability)
    }
}

#[derive(Clone)]
pub struct LinkStore {
    pool: SqlitePool,
}

impl LinkStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn ensure_host_identity(&self) -> Result<String, String> {
        if let Some(row) = sqlx::query("SELECT device_id FROM link_host_identity WHERE id = 1")
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?
        {
            return Ok(row.get("device_id"));
        }
        let device_id = format!("desktop-{}", super::pairing::random_hex(8));
        sqlx::query(
            "INSERT OR IGNORE INTO link_host_identity (id, device_id, created_at) VALUES (1, ?1, ?2)",
        )
        .bind(&device_id)
        .bind(super::protocol::now_iso())
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        let row = sqlx::query("SELECT device_id FROM link_host_identity WHERE id = 1")
            .fetch_one(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(row.get("device_id"))
    }

    pub async fn has_host_identity(&self) -> Result<bool, String> {
        let row = sqlx::query("SELECT 1 FROM link_host_identity WHERE id = 1 LIMIT 1")
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(row.is_some())
    }

    pub async fn create_device(
        &self,
        name: &str,
        platform: &str,
        scopes: &[LinkCapability],
        secret: &str,
    ) -> Result<LinkDevice, String> {
        let protected = protect_api_key(secret);
        let device = LinkDevice {
            device_id: format!("phone-{}", super::pairing::random_hex(8)),
            name: name.to_string(),
            platform: platform.to_string(),
            credential_id: format!("cred-{}", super::pairing::random_hex(12)),
            scopes: scopes.to_vec(),
            paired_at: super::protocol::now_iso(),
            last_seen_at: None,
            revoked_at: None,
        };
        let scopes_json = serde_json::to_string(&device.scopes).map_err(|err| err.to_string())?;
        sqlx::query(
            "INSERT INTO link_devices (
                device_id, name, platform, credential_id, credential_salt,
                credential_ciphertext, scopes, paired_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&device.device_id)
        .bind(&device.name)
        .bind(&device.platform)
        .bind(&device.credential_id)
        .bind(&protected.salt_b64)
        .bind(&protected.ciphertext_b64)
        .bind(scopes_json)
        .bind(&device.paired_at)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(device)
    }

    pub async fn find_device_by_credential(
        &self,
        credential_id: &str,
    ) -> Result<Option<LinkDevice>, String> {
        let row = sqlx::query(
            "SELECT device_id, name, platform, credential_id, scopes, paired_at,
                    last_seen_at, revoked_at
             FROM link_devices WHERE credential_id = ?1 LIMIT 1",
        )
        .bind(credential_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        row.map(device_from_row).transpose()
    }

    pub async fn reveal_credential(&self, credential_id: &str) -> Result<Option<String>, String> {
        let row = sqlx::query(
            "SELECT credential_salt, credential_ciphertext FROM link_devices
             WHERE credential_id = ?1 AND revoked_at IS NULL LIMIT 1",
        )
        .bind(credential_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        let Some(row) = row else {
            return Ok(None);
        };
        let salt: String = row.get("credential_salt");
        let ciphertext: String = row.get("credential_ciphertext");
        reveal_api_key(&salt, &ciphertext)
            .map(Some)
            .map_err(|err| format!("Failed to reveal Link credential: {err}"))
    }

    pub async fn list_devices(&self) -> Result<Vec<LinkDevice>, String> {
        let rows = sqlx::query(
            "SELECT device_id, name, platform, credential_id, scopes, paired_at,
                    last_seen_at, revoked_at
             FROM link_devices ORDER BY paired_at DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?;
        rows.into_iter().map(device_from_row).collect()
    }

    pub async fn mark_seen(&self, device_id: &str) -> Result<(), String> {
        sqlx::query("UPDATE link_devices SET last_seen_at = ?1 WHERE device_id = ?2")
            .bind(super::protocol::now_iso())
            .bind(device_id)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }

    pub async fn rename_device(&self, device_id: &str, name: &str) -> Result<bool, String> {
        let name = name.trim();
        if name.is_empty() || name.len() > 80 {
            return Err("Device name must be between 1 and 80 characters".to_string());
        }
        let result = sqlx::query(
            "UPDATE link_devices SET name = ?1
             WHERE device_id = ?2 AND revoked_at IS NULL",
        )
        .bind(name)
        .bind(device_id)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn revoke_device(&self, device_id: &str) -> Result<bool, String> {
        let result = sqlx::query(
            "UPDATE link_devices SET revoked_at = ?1
             WHERE device_id = ?2 AND revoked_at IS NULL",
        )
        .bind(super::protocol::now_iso())
        .bind(device_id)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn has_delivery(&self, device_id: &str, event_id: &str) -> Result<bool, String> {
        let row = sqlx::query(
            "SELECT 1 FROM link_delivery_receipts WHERE device_id = ?1 AND event_id = ?2",
        )
        .bind(device_id)
        .bind(event_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(row.is_some())
    }

    pub async fn record_delivery_once(
        &self,
        device_id: &str,
        event_id: &str,
    ) -> Result<bool, String> {
        let result = sqlx::query(
            "INSERT OR IGNORE INTO link_delivery_receipts (device_id, event_id, delivered_at)
             VALUES (?1, ?2, ?3)",
        )
        .bind(device_id)
        .bind(event_id)
        .bind(super::protocol::now_iso())
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn read_setting(&self, key: &str) -> Result<Option<serde_json::Value>, String> {
        let row = sqlx::query("SELECT value FROM link_settings WHERE key = ?1")
            .bind(key)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(row.and_then(|row| {
            let raw: String = row.get("value");
            serde_json::from_str(&raw).ok()
        }))
    }

    pub async fn write_setting(&self, key: &str, value: &serde_json::Value) -> Result<(), String> {
        let encoded = serde_json::to_string(value).map_err(|err| err.to_string())?;
        sqlx::query(
            "INSERT INTO link_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(encoded)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn apply_push(
        &self,
        group_id: SyncGroupId,
        records: &[SyncRecord],
    ) -> Result<(u32, Vec<String>), String> {
        let _write_guard = crate::db::local_data_write_gate::lock_local_data_write(None)
            .await
            .map_err(|error| error.to_string())?;
        let mut applied = 0;
        let mut rejected = Vec::new();
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        sqlx::query("INSERT OR REPLACE INTO link_sync_suppress (id) VALUES (1)")
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        for record in records {
            if record.group_id != group_id || !is_valid_record(record) {
                rejected.push(record.id.clone());
                continue;
            }
            let projection = term_projection(group_id, record);
            if matches!(projection, TermProjection::Invalid) {
                rejected.push(record.id.clone());
                continue;
            }
            let existing = sqlx::query(
                "SELECT schema_version, origin_device_id, origin_seq, updated_at,
                        deleted, deletion_seq, payload
                 FROM link_sync_records WHERE group_id = ?1 AND id = ?2",
            )
            .bind(group_id.as_str())
            .bind(&record.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
            let replace = match existing.as_ref() {
                None => true,
                Some(row) => incoming_wins(row, record, group_id.is_append_only()),
            };
            if !replace {
                applied += 1;
                continue;
            }
            if matches!(projection, TermProjection::NotTerm) {
                if !super::projection::apply(&mut tx, record).await? {
                    rejected.push(record.id.clone());
                    continue;
                }
            } else {
                apply_term_projection(&mut tx, &record.id, &projection).await?;
            }
            let payload = record
                .payload
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|err| err.to_string())?;
            sqlx::query(
                "INSERT INTO link_sync_records (
                    group_id, id, schema_version, origin_device_id, origin_seq,
                    updated_at, deleted, deletion_seq, payload
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(group_id, id) DO UPDATE SET
                    revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
                    schema_version = excluded.schema_version,
                    origin_device_id = excluded.origin_device_id,
                    origin_seq = excluded.origin_seq,
                    updated_at = excluded.updated_at,
                    deleted = excluded.deleted,
                    deletion_seq = excluded.deletion_seq,
                    payload = excluded.payload",
            )
            .bind(group_id.as_str())
            .bind(&record.id)
            .bind(record.schema_version as i64)
            .bind(&record.origin_device_id)
            .bind(record.origin_seq as i64)
            .bind(&record.updated_at)
            .bind(record.deleted as i64)
            .bind(record.deletion_seq.map(|value| value as i64))
            .bind(payload)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
            applied += 1;
        }
        sqlx::query("DELETE FROM link_sync_suppress")
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok((applied, rejected))
    }

    /// Caller holds the local data write guard.
    pub async fn capture_term_change(&self, term: &Term, deleted: bool) -> Result<(), String> {
        if !self.has_host_identity().await? {
            return Ok(());
        }
        let deleted = deleted || term.is_deleted;
        let origin_device_id = self.ensure_host_identity().await?;
        let group_id = if term.is_replacement {
            SyncGroupId::Replacements
        } else {
            SyncGroupId::Dictionary
        };
        let payload = if deleted {
            None
        } else if term.is_replacement {
            Some(serde_json::json!({
                "source": term.source_value,
                "destination": term.destination_value,
            }))
        } else {
            Some(serde_json::json!({
                "term": term.source_value,
                "replacement": term.destination_value,
            }))
        };
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let origin_seq = next_origin_seq(&mut tx, &origin_device_id).await?;
        upsert_sync_record(
            &mut tx,
            group_id,
            &term.id,
            &origin_device_id,
            origin_seq,
            deleted,
            payload,
        )
        .await?;
        tx.commit().await.map_err(db_error)
    }

    /// Exports terms that predate Link so a first pairing sees the existing dictionary.
    pub async fn backfill_terms(&self) -> Result<u32, String> {
        let _write_guard = crate::db::local_data_write_gate::lock_local_data_write(None)
            .await
            .map_err(|error| error.to_string())?;
        let terms = term_queries::fetch_terms(self.pool.clone())
            .await
            .map_err(|error| error.to_string())?;
        if terms.is_empty() {
            return Ok(0);
        }
        let origin_device_id = self.ensure_host_identity().await?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let mut written = 0;
        for term in terms {
            let group_id = if term.is_replacement {
                SyncGroupId::Replacements
            } else {
                SyncGroupId::Dictionary
            };
            let exists = sqlx::query(
                "SELECT 1 FROM link_sync_records WHERE group_id = ?1 AND id = ?2 LIMIT 1",
            )
            .bind(group_id.as_str())
            .bind(&term.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
            if exists.is_some() {
                continue;
            }
            let origin_seq = next_origin_seq(&mut tx, &origin_device_id).await?;
            let payload = if term.is_replacement {
                serde_json::json!({
                    "source": term.source_value,
                    "destination": term.destination_value,
                })
            } else {
                serde_json::json!({
                    "term": term.source_value,
                    "replacement": term.destination_value,
                })
            };
            upsert_sync_record(
                &mut tx,
                group_id,
                &term.id,
                &origin_device_id,
                origin_seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }
        tx.commit().await.map_err(db_error)?;
        Ok(written)
    }

    /// Exports existing desktop rows for every sync group before a phone pairs.
    pub async fn backfill_all(&self) -> Result<u32, String> {
        let _write_guard = crate::db::local_data_write_gate::lock_local_data_write(None)
            .await
            .map_err(|error| error.to_string())?;
        if !self.has_host_identity().await? {
            return Ok(0);
        }
        let origin = self.ensure_host_identity().await?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let mut written = 0u32;

        let rows = sqlx::query(
            "SELECT id, name, bio, preferred_language, company, title, styling_mode,
                    selected_tone_id, active_tone_ids FROM user_profiles",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Profile, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "name": row.get::<String, _>("name"),
                "bio": row.get::<String, _>("bio"),
                "preferredLanguage": row.try_get::<Option<String>, _>("preferred_language").unwrap_or(None),
                "company": row.try_get::<Option<String>, _>("company").unwrap_or(None),
                "title": row.try_get::<Option<String>, _>("title").unwrap_or(None),
                "stylingMode": row.try_get::<Option<String>, _>("styling_mode").unwrap_or(None),
                "selectedToneId": row.try_get::<Option<String>, _>("selected_tone_id").unwrap_or(None),
                "activeToneIds": row.try_get::<Option<String>, _>("active_tone_ids").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Profile,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT user_id, transcription_mode, transcription_model_size, post_processing_mode,
                    active_tone_id, language_switch_enabled, secondary_dictation_language,
                    active_dictation_language, additional_dictation_languages,
                    incognito_mode_enabled, incognito_mode_include_in_stats, review_before_insert,
                    spoken_commands_enabled, auto_learn_dictionary_enabled,
                    auto_learn_from_edits_enabled, expansion_flags FROM user_preferences",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("user_id");
            if sync_record_exists(&mut tx, SyncGroupId::Preferences, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "transcriptionMode": row.try_get::<Option<String>, _>("transcription_mode").unwrap_or(None),
                "transcriptionModelSize": row.try_get::<Option<String>, _>("transcription_model_size").unwrap_or(None),
                "postProcessingMode": row.try_get::<Option<String>, _>("post_processing_mode").unwrap_or(None),
                "activeToneId": row.try_get::<Option<String>, _>("active_tone_id").unwrap_or(None),
                "languageSwitchEnabled": row.try_get::<Option<i64>, _>("language_switch_enabled").unwrap_or(None).unwrap_or(0) != 0,
                "secondaryDictationLanguage": row.try_get::<Option<String>, _>("secondary_dictation_language").unwrap_or(None),
                "activeDictationLanguage": row.try_get::<Option<String>, _>("active_dictation_language").unwrap_or(None),
                "additionalDictationLanguages": row.try_get::<Option<String>, _>("additional_dictation_languages").unwrap_or(None),
                "incognitoModeEnabled": row.try_get::<Option<i64>, _>("incognito_mode_enabled").unwrap_or(None).unwrap_or(0) != 0,
                "incognitoModeIncludeInStats": row.try_get::<Option<i64>, _>("incognito_mode_include_in_stats").unwrap_or(None).unwrap_or(0) != 0,
                "reviewBeforeInsert": row.try_get::<Option<i64>, _>("review_before_insert").unwrap_or(None).map(|value| value != 0),
                "spokenCommandsEnabled": row.try_get::<Option<i64>, _>("spoken_commands_enabled").unwrap_or(None).unwrap_or(1) != 0,
                "autoLearnDictionaryEnabled": row.try_get::<Option<i64>, _>("auto_learn_dictionary_enabled").unwrap_or(None).unwrap_or(1) != 0,
                "autoLearnFromEditsEnabled": row.try_get::<Option<i64>, _>("auto_learn_from_edits_enabled").unwrap_or(None).unwrap_or(0) != 0,
                "expansionFlags": row.try_get::<Option<String>, _>("expansion_flags").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Preferences,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT id, name, provider, transcription_model, post_processing_model,
                    openrouter_config, base_url, azure_region, include_v1_path,
                    transcription_path FROM api_keys",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Providers, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "name": row.get::<String, _>("name"),
                "provider": row.get::<String, _>("provider"),
                "transcriptionModel": row.try_get::<Option<String>, _>("transcription_model").unwrap_or(None),
                "postProcessingModel": row.try_get::<Option<String>, _>("post_processing_model").unwrap_or(None),
                "openrouterConfig": row.try_get::<Option<String>, _>("openrouter_config").unwrap_or(None),
                "baseUrl": row.try_get::<Option<String>, _>("base_url").unwrap_or(None),
                "azureRegion": row.try_get::<Option<String>, _>("azure_region").unwrap_or(None),
                "includeV1Path": row.try_get::<Option<i64>, _>("include_v1_path").unwrap_or(None).map(|value| value != 0),
                "transcriptionPath": row.try_get::<Option<String>, _>("transcription_path").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Providers,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT id, name, prompt_template, created_at, sort_order, category,
                    output_length, example_input_output FROM tones",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Styles, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "name": row.get::<String, _>("name"),
                "promptTemplate": row.get::<String, _>("prompt_template"),
                "createdAt": row.get::<i64, _>("created_at"),
                "sortOrder": row.get::<i64, _>("sort_order"),
                "category": row.try_get::<Option<String>, _>("category").unwrap_or(None),
                "outputLength": row.try_get::<Option<String>, _>("output_length").unwrap_or(None),
                "exampleInputOutput": row.try_get::<Option<String>, _>("example_input_output").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Styles,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT id, transcript, timestamp, model_size, sanitized_transcript,
                    transcription_mode, post_process_mode FROM transcriptions",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::History, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "transcript": row.get::<String, _>("transcript"),
                "timestamp": row.get::<i64, _>("timestamp"),
                "modelSize": row.try_get::<Option<String>, _>("model_size").unwrap_or(None),
                "sanitizedTranscript": row.try_get::<Option<String>, _>("sanitized_transcript").unwrap_or(None),
                "transcriptionMode": row.try_get::<Option<String>, _>("transcription_mode").unwrap_or(None),
                "postProcessMode": row.try_get::<Option<String>, _>("post_process_mode").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::History,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query("SELECT id, title, created_at, updated_at FROM conversations")
            .fetch_all(&mut *tx)
            .await
            .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Chat, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "recordType": "conversation",
                "title": row.get::<String, _>("title"),
                "createdAt": row.get::<i64, _>("created_at"),
                "updatedAt": row.get::<i64, _>("updated_at"),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Chat,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }
        let rows = sqlx::query(
            "SELECT id, conversation_id, role, content, created_at, metadata FROM chat_messages",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Chat, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "recordType": "message",
                "conversationId": row.get::<String, _>("conversation_id"),
                "role": row.get::<String, _>("role"),
                "text": row.get::<String, _>("content"),
                "createdAt": row.get::<i64, _>("created_at"),
                "metadata": row.try_get::<Option<String>, _>("metadata").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Chat,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT event_id, local_date, word_count, source FROM daily_word_activity_events",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("event_id");
            if sync_record_exists(&mut tx, SyncGroupId::Usage, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "localDate": row.get::<String, _>("local_date"),
                "wordCount": row.get::<i64, _>("word_count"),
                "source": row.get::<String, _>("source"),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Usage,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query("SELECT id, name, created_at, tone_id FROM app_targets")
            .fetch_all(&mut *tx)
            .await
            .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("id");
            if sync_record_exists(&mut tx, SyncGroupId::Targets, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "name": row.get::<String, _>("name"),
                "createdAt": row.get::<String, _>("created_at"),
                "toneId": row.try_get::<Option<String>, _>("tone_id").unwrap_or(None),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Targets,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        let rows = sqlx::query(
            "SELECT user_id, agent_mode, agent_max_iterations, agent_permission_timeout_ms
             FROM user_preferences WHERE agent_mode IS NOT NULL",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        for row in rows {
            let id: String = row.get("user_id");
            if sync_record_exists(&mut tx, SyncGroupId::Agent, &id).await? {
                continue;
            }
            let payload = serde_json::json!({
                "agentMode": row.try_get::<Option<String>, _>("agent_mode").unwrap_or(None),
                "agentMaxIterations": row.get::<i64, _>("agent_max_iterations"),
                "agentPermissionTimeoutMs": row.get::<i64, _>("agent_permission_timeout_ms"),
            });
            let seq = next_origin_seq(&mut tx, &origin).await?;
            upsert_sync_record(
                &mut tx,
                SyncGroupId::Agent,
                &id,
                &origin,
                seq,
                false,
                Some(payload),
            )
            .await?;
            written += 1;
        }

        tx.commit().await.map_err(db_error)?;
        Ok(written)
    }

    pub async fn pull(
        &self,
        group_id: SyncGroupId,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<(Vec<SyncRecord>, Option<String>, bool), String> {
        let limit = limit.clamp(1, 200);
        let after = cursor
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(0);
        let rows = sqlx::query(
            "SELECT revision, schema_version, id, origin_device_id, origin_seq,
                    updated_at, deleted, deletion_seq, payload
             FROM link_sync_records
             WHERE group_id = ?1 AND revision > ?2
             ORDER BY revision ASC LIMIT ?3",
        )
        .bind(group_id.as_str())
        .bind(after)
        .bind(i64::from(limit) + 1)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?;
        let has_more = rows.len() > limit as usize;
        let mut next_cursor = None;
        let mut records = Vec::new();
        for row in rows.into_iter().take(limit as usize) {
            let revision: i64 = row.get("revision");
            next_cursor = Some(revision.to_string());
            records.push(SyncRecord {
                group_id,
                schema_version: row.get::<i64, _>("schema_version") as u32,
                id: row.get("id"),
                origin_device_id: row.get("origin_device_id"),
                origin_seq: row.get::<i64, _>("origin_seq") as u64,
                updated_at: row.get("updated_at"),
                deleted: row.get::<i64, _>("deleted") != 0,
                deletion_seq: row
                    .try_get::<Option<i64>, _>("deletion_seq")
                    .map(|value| value.map(|inner| inner as u64))
                    .unwrap_or(None),
                payload: row
                    .try_get::<Option<String>, _>("payload")
                    .unwrap_or(None)
                    .and_then(|raw| serde_json::from_str(&raw).ok()),
            });
        }
        Ok((records, next_cursor, has_more))
    }
}

async fn sync_record_exists(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    group_id: SyncGroupId,
    id: &str,
) -> Result<bool, String> {
    let row =
        sqlx::query("SELECT 1 FROM link_sync_records WHERE group_id = ?1 AND id = ?2 LIMIT 1")
            .bind(group_id.as_str())
            .bind(id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_error)?;
    Ok(row.is_some())
}

async fn next_origin_seq(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    origin_device_id: &str,
) -> Result<u64, String> {
    let row = sqlx::query(
        "SELECT COALESCE(MAX(origin_seq), 0) + 1 AS next_seq
         FROM link_sync_records WHERE origin_device_id = ?1",
    )
    .bind(origin_device_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(row.get::<i64, _>("next_seq") as u64)
}

async fn upsert_sync_record(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    group_id: SyncGroupId,
    id: &str,
    origin_device_id: &str,
    origin_seq: u64,
    deleted: bool,
    payload: Option<serde_json::Value>,
) -> Result<(), String> {
    let payload = payload
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| error.to_string())?;
    sqlx::query(
        "INSERT INTO link_sync_records (
            group_id, id, schema_version, origin_device_id, origin_seq,
            updated_at, deleted, deletion_seq, payload
         ) VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(group_id, id) DO UPDATE SET
            revision = (SELECT COALESCE(MAX(revision), 0) + 1 FROM link_sync_records),
            schema_version = excluded.schema_version,
            origin_device_id = excluded.origin_device_id,
            origin_seq = excluded.origin_seq,
            updated_at = excluded.updated_at,
            deleted = excluded.deleted,
            deletion_seq = excluded.deletion_seq,
            payload = excluded.payload",
    )
    .bind(group_id.as_str())
    .bind(id)
    .bind(origin_device_id)
    .bind(origin_seq as i64)
    .bind(super::protocol::now_iso())
    .bind(deleted as i64)
    .bind(if deleted {
        Some(origin_seq as i64)
    } else {
        None
    })
    .bind(payload)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(())
}

enum TermProjection {
    NotTerm,
    Deleted,
    Upsert {
        is_replacement: bool,
        source: String,
        destination: String,
    },
    Invalid,
}

fn term_projection(group_id: SyncGroupId, record: &SyncRecord) -> TermProjection {
    if !matches!(
        group_id,
        SyncGroupId::Dictionary | SyncGroupId::Replacements
    ) {
        return TermProjection::NotTerm;
    }
    if record.deleted {
        return TermProjection::Deleted;
    }
    let Some(payload) = record.payload.as_ref() else {
        return TermProjection::Invalid;
    };
    let is_replacement = group_id == SyncGroupId::Replacements;
    let source = if is_replacement {
        payload.get("source").and_then(serde_json::Value::as_str)
    } else {
        payload.get("term").and_then(serde_json::Value::as_str)
    };
    let destination = if is_replacement {
        payload
            .get("destination")
            .and_then(serde_json::Value::as_str)
    } else {
        Some(
            payload
                .get("replacement")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
        )
    };
    let (Some(source), Some(destination)) = (source, destination) else {
        return TermProjection::Invalid;
    };
    let source = source.trim();
    if source.is_empty() || source.chars().count() > 500 || destination.chars().count() > 500 {
        return TermProjection::Invalid;
    }
    TermProjection::Upsert {
        is_replacement,
        source: source.to_string(),
        destination: destination.to_string(),
    }
}

async fn apply_term_projection(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    id: &str,
    projection: &TermProjection,
) -> Result<(), String> {
    match projection {
        TermProjection::NotTerm => Ok(()),
        TermProjection::Invalid => Err("invalid term projection".to_string()),
        TermProjection::Deleted => {
            sqlx::query("UPDATE terms SET is_deleted = 1 WHERE id = ?1")
                .bind(id)
                .execute(&mut **tx)
                .await
                .map_err(db_error)?;
            Ok(())
        }
        TermProjection::Upsert {
            is_replacement,
            source,
            destination,
        } => {
            sqlx::query(
                "INSERT INTO terms (
                    id, created_at, created_by_user_id, source_value, destination_value,
                    is_replacement, is_deleted
                 ) VALUES (?1, ?2, 'link', ?3, ?4, ?5, 0)
                 ON CONFLICT(id) DO UPDATE SET
                    source_value = excluded.source_value,
                    destination_value = excluded.destination_value,
                    is_replacement = excluded.is_replacement,
                    is_deleted = 0",
            )
            .bind(id)
            .bind(chrono::Utc::now().timestamp_millis())
            .bind(source)
            .bind(destination)
            .bind(*is_replacement as i64)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
            Ok(())
        }
    }
}

fn is_valid_record(record: &SyncRecord) -> bool {
    if record.schema_version == 0 || record.schema_version > 1 {
        return false;
    }
    if record.id.is_empty() || record.id.len() > 200 {
        return false;
    }
    if record.origin_device_id.is_empty() || record.origin_device_id.len() > 200 {
        return false;
    }
    let size = record
        .payload
        .as_ref()
        .and_then(|value| serde_json::to_vec(value).ok())
        .map(|bytes| bytes.len())
        .unwrap_or(0);
    size <= 256 * 1024
}

fn incoming_wins(
    existing: &sqlx::sqlite::SqliteRow,
    incoming: &SyncRecord,
    append_only: bool,
) -> bool {
    let existing_deleted: i64 = existing.get("deleted");
    if append_only {
        if existing_deleted == 0 {
            return incoming.deleted;
        }
        let existing_seq = existing
            .try_get::<Option<i64>, _>("deletion_seq")
            .unwrap_or(None)
            .unwrap_or(0);
        return incoming.deleted && incoming.deletion_seq.unwrap_or(0) as i64 > existing_seq;
    }
    let existing_updated: String = existing.get("updated_at");
    let existing_origin: String = existing.get("origin_device_id");
    let incoming_key = (&incoming.updated_at, &incoming.origin_device_id);
    let existing_key = (&existing_updated, &existing_origin);
    if incoming_key != existing_key {
        return incoming_key > existing_key;
    }
    match (existing_deleted != 0, incoming.deleted) {
        (false, true) => true,
        (true, false) => false,
        _ => incoming.origin_device_id > existing_origin,
    }
}

fn device_from_row(row: sqlx::sqlite::SqliteRow) -> Result<LinkDevice, String> {
    let scopes: String = row.get("scopes");
    Ok(LinkDevice {
        device_id: row.get("device_id"),
        name: row.get("name"),
        platform: row.get("platform"),
        credential_id: row.get("credential_id"),
        scopes: serde_json::from_str(&scopes).unwrap_or_default(),
        paired_at: row.get("paired_at"),
        last_seen_at: row.try_get("last_seen_at").unwrap_or(None),
        revoked_at: row.try_get("revoked_at").unwrap_or(None),
    })
}

fn db_error(error: sqlx::Error) -> String {
    format!("Link database error: {error}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::preferences_queries::LOCAL_USER_ID;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn store() -> LinkStore {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("memory sqlite");
        sqlx::raw_sql(include_str!("../../db/migrations/003_terms.sql"))
            .execute(&pool)
            .await
            .expect("terms schema");
        sqlx::raw_sql(include_str!(
            "../../db/migrations/012_terms_is_replacement.sql"
        ))
        .execute(&pool)
        .await
        .expect("replacement column");
        sqlx::raw_sql(crate::db::LINK_V2_HOST_MIGRATION_SQL)
            .execute(&pool)
            .await
            .expect("schema");
        sqlx::raw_sql("CREATE TABLE link_sync_suppress (id INTEGER PRIMARY KEY CHECK (id = 1))")
            .execute(&pool)
            .await
            .expect("suppress table");
        LinkStore::new(pool)
    }

    async fn full_store() -> LinkStore {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("memory sqlite");
        sqlx::raw_sql(
            r#"
            CREATE TABLE user_profiles (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, bio TEXT NOT NULL,
                onboarded INTEGER NOT NULL DEFAULT 0, preferred_language TEXT,
                company TEXT, title TEXT, styling_mode TEXT, selected_tone_id TEXT,
                active_tone_ids TEXT, created_at TEXT, onboarded_at TEXT
            );
            CREATE TABLE user_preferences (
                user_id TEXT PRIMARY KEY, transcription_mode TEXT,
                transcription_model_size TEXT, post_processing_mode TEXT,
                active_tone_id TEXT, language_switch_enabled INTEGER DEFAULT 0,
                secondary_dictation_language TEXT, active_dictation_language TEXT,
                additional_dictation_languages TEXT,
                incognito_mode_enabled INTEGER DEFAULT 0,
                incognito_mode_include_in_stats INTEGER DEFAULT 0,
                review_before_insert INTEGER, spoken_commands_enabled INTEGER DEFAULT 1,
                auto_learn_dictionary_enabled INTEGER DEFAULT 1,
                auto_learn_from_edits_enabled INTEGER DEFAULT 0,
                expansion_flags TEXT DEFAULT '{}', agent_mode TEXT,
                agent_max_iterations INTEGER DEFAULT 20,
                agent_permission_timeout_ms INTEGER DEFAULT 60000
            );
            CREATE TABLE api_keys (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL,
                created_at INTEGER NOT NULL, salt TEXT NOT NULL, key_hash TEXT NOT NULL,
                key_ciphertext TEXT NOT NULL, key_suffix TEXT,
                transcription_model TEXT, post_processing_model TEXT,
                openrouter_config TEXT, base_url TEXT, azure_region TEXT,
                include_v1_path INTEGER DEFAULT 1, transcription_path TEXT
            );
            CREATE TABLE tones (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt_template TEXT NOT NULL,
                created_at INTEGER NOT NULL, sort_order INTEGER DEFAULT 0,
                category TEXT, output_length TEXT, example_input_output TEXT
            );
            CREATE TABLE transcriptions (
                id TEXT PRIMARY KEY, transcript TEXT NOT NULL, timestamp INTEGER NOT NULL,
                model_size TEXT, sanitized_transcript TEXT, transcription_mode TEXT,
                post_process_mode TEXT
            );
            CREATE TABLE conversations (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE chat_messages (
                id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
                content TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT
            );
            CREATE TABLE daily_word_activity (
                local_date TEXT PRIMARY KEY, word_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE daily_word_activity_events (
                event_id TEXT PRIMARY KEY, local_date TEXT NOT NULL,
                word_count INTEGER NOT NULL, source TEXT NOT NULL
            );
            CREATE TABLE app_targets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
                tone_id TEXT
            );
            CREATE TABLE terms (
                id TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
                created_by_user_id TEXT, source_value TEXT NOT NULL,
                destination_value TEXT NOT NULL, is_replacement INTEGER NOT NULL DEFAULT 0,
                is_deleted INTEGER NOT NULL DEFAULT 0
            );
            "#,
        )
        .execute(&pool)
        .await
        .expect("portable tables");
        sqlx::raw_sql(crate::db::LINK_V2_HOST_MIGRATION_SQL)
            .execute(&pool)
            .await
            .expect("link schema");
        sqlx::raw_sql(crate::db::LINK_SYNC_CAPTURE_MIGRATION_SQL)
            .execute(&pool)
            .await
            .expect("capture schema");
        LinkStore::new(pool)
    }

    fn record(id: &str, updated: &str, deleted: bool) -> SyncRecord {
        record_in(SyncGroupId::Dictionary, id, updated, deleted)
    }

    fn record_in(group_id: SyncGroupId, id: &str, updated: &str, deleted: bool) -> SyncRecord {
        SyncRecord {
            group_id,
            schema_version: 1,
            id: id.to_string(),
            origin_device_id: "phone-a".to_string(),
            origin_seq: 1,
            updated_at: updated.to_string(),
            deleted,
            deletion_seq: if deleted { Some(2) } else { None },
            payload: Some(serde_json::json!({"term": id})),
        }
    }

    #[tokio::test]
    async fn rename_updates_active_devices_only() {
        let store = store().await;
        let device = store
            .create_device("Pixel", "android", &[LinkCapability::Sync], "secret")
            .await
            .expect("device");
        assert!(store
            .rename_device(&device.device_id, "  Desk phone  ")
            .await
            .expect("rename"));
        let renamed = store
            .list_devices()
            .await
            .expect("list")
            .into_iter()
            .find(|entry| entry.device_id == device.device_id)
            .expect("device");
        assert_eq!(renamed.name, "Desk phone");
        assert!(!store
            .rename_device(&device.device_id, "   ")
            .await
            .expect_err("blank name must fail")
            .is_empty());
        store
            .revoke_device(&device.device_id)
            .await
            .expect("revoke");
        assert!(!store
            .rename_device(&device.device_id, "After revoke")
            .await
            .expect("rename revoked"));
    }

    #[tokio::test]
    async fn credential_is_encrypted_and_revealable() {
        let store = store().await;
        let device = store
            .create_device(
                "Pixel",
                "android",
                &[LinkCapability::Sync, LinkCapability::DictationDeliver],
                "secret-value",
            )
            .await
            .expect("device");
        let found = store
            .find_device_by_credential(&device.credential_id)
            .await
            .expect("find")
            .expect("device");
        assert_eq!(found.device_id, device.device_id);
        assert_eq!(
            store
                .reveal_credential(&device.credential_id)
                .await
                .expect("reveal")
                .as_deref(),
            Some("secret-value")
        );
        assert!(store
            .revoke_device(&device.device_id)
            .await
            .expect("revoke"));
        assert!(store
            .find_device_by_credential(&device.credential_id)
            .await
            .expect("find")
            .expect("device")
            .revoked_at
            .is_some());
    }

    #[tokio::test]
    async fn push_uses_last_writer_wins_and_is_idempotent() {
        let store = store().await;
        let first = record("one", "2026-01-01T00:00:00Z", false);
        assert_eq!(
            store
                .apply_push(SyncGroupId::Dictionary, &[first.clone()])
                .await
                .unwrap(),
            (1, vec![])
        );
        let stale = record("one", "2025-01-01T00:00:00Z", true);
        store
            .apply_push(SyncGroupId::Dictionary, &[stale])
            .await
            .unwrap();
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert_eq!(records.len(), 1);
        assert!(!records[0].deleted);
        let newer = record("one", "2026-02-01T00:00:00Z", true);
        store
            .apply_push(SyncGroupId::Dictionary, &[newer])
            .await
            .unwrap();
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert!(records[0].deleted);
    }

    #[tokio::test]
    async fn push_rejects_invalid_records() {
        let store = store().await;
        let mut oversized = record("oversized", "2026-12-01T00:00:00Z", false);
        oversized.payload = Some(serde_json::json!({
            "term": "x".repeat(256 * 1024 + 1),
            "replacement": "",
        }));
        let mut bad_schema = record("bad-schema", "2026-12-01T00:00:00Z", false);
        bad_schema.schema_version = 2;
        let valid = record("valid", "2026-12-01T00:00:00Z", false);
        let (applied, rejected) = store
            .apply_push(SyncGroupId::Dictionary, &[oversized, bad_schema, valid])
            .await
            .expect("push");
        assert_eq!(applied, 1);
        assert_eq!(rejected, vec!["oversized", "bad-schema"]);
        let (records, _, _) = store
            .pull(SyncGroupId::Dictionary, None, 10)
            .await
            .expect("pull");
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "valid");
    }

    #[tokio::test]
    async fn pull_pages_by_cursor() {
        let store = store().await;
        for index in 0..5 {
            let record = record(&format!("r{index}"), "2026-01-01T00:00:00Z", false);
            store
                .apply_push(SyncGroupId::Dictionary, &[record])
                .await
                .unwrap();
        }
        let (first, cursor, more) = store.pull(SyncGroupId::Dictionary, None, 2).await.unwrap();
        assert_eq!(first.len(), 2);
        assert!(more);
        let (second, _, more) = store
            .pull(SyncGroupId::Dictionary, cursor.as_deref(), 2)
            .await
            .unwrap();
        assert_eq!(second.len(), 2);
        assert!(more);
        assert_ne!(first[1].id, second[0].id);
    }

    #[tokio::test]
    async fn delivery_receipts_deduplicate() {
        let store = store().await;
        assert!(store.record_delivery_once("phone", "event").await.unwrap());
        assert!(!store.record_delivery_once("phone", "event").await.unwrap());
    }

    #[tokio::test]
    async fn push_projects_dictionary_and_replacements_into_terms() {
        let store = store().await;
        let mut dictionary = record("dict", "2026-03-01T00:00:00Z", false);
        dictionary.payload = Some(serde_json::json!({
            "term": "maus",
            "replacement": "voice",
        }));
        let mut replacement = record_in(
            SyncGroupId::Replacements,
            "repl",
            "2026-03-01T00:00:00Z",
            false,
        );
        replacement.payload = Some(serde_json::json!({
            "source": "btw",
            "destination": "by the way",
            "enabled": true,
        }));
        assert_eq!(
            store
                .apply_push(SyncGroupId::Dictionary, &[dictionary])
                .await
                .unwrap(),
            (1, vec![])
        );
        assert_eq!(
            store
                .apply_push(SyncGroupId::Replacements, &[replacement])
                .await
                .unwrap(),
            (1, vec![])
        );
        let terms = term_queries::fetch_terms(store.pool().clone())
            .await
            .expect("terms");
        let dictionary = terms
            .iter()
            .find(|term| term.id == "dict")
            .expect("dictionary term");
        assert_eq!(dictionary.source_value, "maus");
        assert_eq!(dictionary.destination_value, "voice");
        assert!(!dictionary.is_replacement);
        let replacement = terms
            .iter()
            .find(|term| term.id == "repl")
            .expect("replacement term");
        assert_eq!(replacement.source_value, "btw");
        assert_eq!(replacement.destination_value, "by the way");
        assert!(replacement.is_replacement);
    }

    #[tokio::test]
    async fn push_projects_term_tombstones() {
        let store = store().await;
        let mut dictionary = record("dict", "2026-03-01T00:00:00Z", false);
        dictionary.payload = Some(serde_json::json!({
            "term": "maus",
            "replacement": "voice",
        }));
        store
            .apply_push(SyncGroupId::Dictionary, &[dictionary])
            .await
            .unwrap();
        let mut tombstone = record("dict", "2026-03-02T00:00:00Z", true);
        tombstone.payload = None;
        store
            .apply_push(SyncGroupId::Dictionary, &[tombstone])
            .await
            .unwrap();
        assert!(term_queries::fetch_terms(store.pool().clone())
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn push_rejects_an_invalid_term_payload_without_storing_it() {
        let store = store().await;
        let mut invalid = record("invalid", "2026-03-01T00:00:00Z", false);
        invalid.payload = Some(serde_json::json!({ "term": "", "replacement": "" }));
        assert_eq!(
            store
                .apply_push(SyncGroupId::Dictionary, &[invalid])
                .await
                .unwrap(),
            (0, vec!["invalid".to_string()])
        );
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert!(records.is_empty());
    }

    #[tokio::test]
    async fn a_stale_term_push_does_not_overwrite_the_projection() {
        let store = store().await;
        let mut newer = record("dict", "2026-03-02T00:00:00Z", false);
        newer.payload = Some(serde_json::json!({
            "term": "maus",
            "replacement": "voice",
        }));
        let mut older = record("dict", "2026-03-01T00:00:00Z", false);
        older.payload = Some(serde_json::json!({
            "term": "old",
            "replacement": "stale",
        }));
        store
            .apply_push(SyncGroupId::Dictionary, &[newer])
            .await
            .unwrap();
        store
            .apply_push(SyncGroupId::Dictionary, &[older])
            .await
            .unwrap();
        let terms = term_queries::fetch_terms(store.pool().clone())
            .await
            .unwrap();
        assert_eq!(terms[0].source_value, "maus");
        assert_eq!(terms[0].destination_value, "voice");
    }

    #[tokio::test]
    async fn capture_and_backfill_export_desktop_terms() {
        let store = store().await;
        store.ensure_host_identity().await.expect("identity");
        let term = Term {
            id: "captured".to_string(),
            created_at: 1_700_000_000_000,
            created_by_user_id: "user".to_string(),
            source_value: "hello".to_string(),
            destination_value: "hi".to_string(),
            is_replacement: false,
            is_deleted: false,
        };
        store
            .capture_term_change(&term, false)
            .await
            .expect("capture");
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "captured");
        assert_eq!(
            records[0].payload.as_ref().unwrap()["term"],
            serde_json::json!("hello")
        );

        let backfilled = Term {
            id: "backfilled".to_string(),
            ..term.clone()
        };
        term_queries::insert_term(store.pool().clone(), &backfilled)
            .await
            .expect("insert");
        assert_eq!(store.backfill_terms().await.expect("backfill"), 1);
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert_eq!(records.len(), 2);
        assert!(records.iter().any(|record| record.id == "backfilled"));
    }

    #[tokio::test]
    async fn capture_does_nothing_before_link_has_an_identity() {
        let store = store().await;
        let term = Term {
            id: "disabled".to_string(),
            created_at: 1_700_000_000_000,
            created_by_user_id: "user".to_string(),
            source_value: "hello".to_string(),
            destination_value: "hi".to_string(),
            is_replacement: false,
            is_deleted: false,
        };
        store
            .capture_term_change(&term, false)
            .await
            .expect("capture");
        assert!(!store.has_host_identity().await.unwrap());
        let (records, _, _) = store.pull(SyncGroupId::Dictionary, None, 10).await.unwrap();
        assert!(records.is_empty());
    }

    #[tokio::test]
    async fn captured_term_deletion_is_a_tombstone() {
        let store = store().await;
        store.ensure_host_identity().await.expect("identity");
        let term = Term {
            id: "deleted".to_string(),
            created_at: 1_700_000_000_000,
            created_by_user_id: "user".to_string(),
            source_value: "hello".to_string(),
            destination_value: "hi".to_string(),
            is_replacement: true,
            is_deleted: false,
        };
        store
            .capture_term_change(&term, true)
            .await
            .expect("capture");
        let (records, _, _) = store
            .pull(SyncGroupId::Replacements, None, 10)
            .await
            .unwrap();
        assert_eq!(records.len(), 1);
        assert!(records[0].deleted);
        assert_eq!(records[0].deletion_seq, Some(1));
    }

    fn sync_record(group: SyncGroupId, id: &str, payload: serde_json::Value) -> SyncRecord {
        SyncRecord {
            group_id: group,
            schema_version: 1,
            id: id.to_string(),
            origin_device_id: "phone".to_string(),
            origin_seq: 1,
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            deleted: false,
            deletion_seq: None,
            payload: Some(payload),
        }
    }

    #[tokio::test]
    async fn capture_triggers_cover_portable_tables() {
        let store = full_store().await;
        store.ensure_host_identity().await.expect("identity");
        sqlx::query(
            "INSERT INTO user_profiles (id, name, bio, preferred_language)
             VALUES ('user', 'Ada', 'Engineer', 'en')",
        )
        .execute(store.pool())
        .await
        .expect("profile");
        sqlx::query(
            "INSERT INTO api_keys (id, name, provider, created_at, salt, key_hash,
                key_ciphertext, transcription_model)
             VALUES ('key', 'Work', 'openai', 1, 'salt', 'hash', 'secret-cipher', 'whisper-1')",
        )
        .execute(store.pool())
        .await
        .expect("provider");
        sqlx::query(
            "INSERT INTO tones (id, name, prompt_template, created_at, sort_order)
             VALUES ('tone', 'Formal', 'Be formal.', 1, 0)",
        )
        .execute(store.pool())
        .await
        .expect("tone");
        sqlx::query("DELETE FROM tones WHERE id = 'tone'")
            .execute(store.pool())
            .await
            .expect("delete tone");

        let profile = sqlx::query(
            "SELECT payload FROM link_sync_records WHERE group_id = 'profile' AND id = 'user'",
        )
        .fetch_one(store.pool())
        .await
        .expect("profile record");
        let profile_payload: String = profile.get("payload");
        assert!(profile_payload.contains("Ada"));
        assert!(profile_payload.contains("Engineer"));

        let provider = sqlx::query(
            "SELECT payload FROM link_sync_records WHERE group_id = 'providers' AND id = 'key'",
        )
        .fetch_one(store.pool())
        .await
        .expect("provider record");
        let provider_payload: String = provider.get("payload");
        assert!(provider_payload.contains("whisper-1"));
        assert!(!provider_payload.contains("secret-cipher"));
        assert!(!provider_payload.contains("key_hash"));

        let style = sqlx::query(
            "SELECT deleted, deletion_seq FROM link_sync_records
             WHERE group_id = 'styles' AND id = 'tone'",
        )
        .fetch_one(store.pool())
        .await
        .expect("style record");
        assert_eq!(style.get::<i64, _>("deleted"), 1);
        assert!(style.get::<Option<i64>, _>("deletion_seq").is_some());
    }

    #[tokio::test]
    async fn projection_applies_every_group() {
        let store = full_store().await;
        store.ensure_host_identity().await.expect("identity");

        let profile = sync_record(
            SyncGroupId::Profile,
            "user",
            serde_json::json!({
                "name": "Ada",
                "bio": "Engineer",
                "preferredLanguage": "en",
                "company": "Analytical Engines",
                "selectedToneId": "tone",
            }),
        );
        assert_eq!(
            store
                .apply_push(SyncGroupId::Profile, &[profile.clone()])
                .await
                .unwrap(),
            (1, vec![])
        );
        store
            .apply_push(SyncGroupId::Profile, &[profile])
            .await
            .expect("idempotent profile");
        let profile_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM link_sync_records WHERE group_id = 'profile'")
                .fetch_one(store.pool())
                .await
                .expect("profile count");
        assert_eq!(
            profile_count, 1,
            "projection must not echo through triggers"
        );
        let profile_row = sqlx::query(
            "SELECT preferred_language, company, selected_tone_id
             FROM user_profiles WHERE id = ?1",
        )
        .bind(LOCAL_USER_ID)
        .fetch_one(store.pool())
        .await
        .expect("local profile row");
        assert_eq!(profile_row.get::<String, _>("preferred_language"), "en");
        assert_eq!(
            profile_row.get::<String, _>("company"),
            "Analytical Engines"
        );
        assert_eq!(profile_row.get::<String, _>("selected_tone_id"), "tone");

        let preferences = sync_record(
            SyncGroupId::Preferences,
            "user",
            serde_json::json!({
                "transcriptionMode": "local",
                "activeDictationLanguage": "de",
                "incognitoModeEnabled": true,
                "reviewBeforeInsert": true,
                "spokenCommandsEnabled": false,
            }),
        );
        store
            .apply_push(SyncGroupId::Preferences, &[preferences])
            .await
            .expect("preferences");
        let row = sqlx::query(
            "SELECT transcription_mode, active_dictation_language,
                    incognito_mode_enabled, review_before_insert, spoken_commands_enabled
             FROM user_preferences WHERE user_id = ?1",
        )
        .bind(LOCAL_USER_ID)
        .fetch_one(store.pool())
        .await
        .expect("preferences row");
        assert_eq!(row.get::<String, _>("transcription_mode"), "local");
        assert_eq!(row.get::<String, _>("active_dictation_language"), "de");
        assert_eq!(row.get::<i64, _>("incognito_mode_enabled"), 1);
        assert_eq!(row.get::<i64, _>("review_before_insert"), 1);
        assert_eq!(row.get::<i64, _>("spoken_commands_enabled"), 0);

        let provider = sync_record(
            SyncGroupId::Providers,
            "phone-provider",
            serde_json::json!({
                "name": "Phone provider",
                "provider": "openai",
                "transcriptionModel": "whisper-1",
                "baseUrl": "https://api.openai.com/v1",
            }),
        );
        store
            .apply_push(SyncGroupId::Providers, &[provider])
            .await
            .expect("provider");
        let provider_row = sqlx::query(
            "SELECT provider, transcription_model FROM link_provider_profiles WHERE id = 'phone-provider'",
        )
        .fetch_one(store.pool())
        .await
        .expect("provider row");
        assert_eq!(provider_row.get::<String, _>("provider"), "openai");
        assert_eq!(
            provider_row.get::<String, _>("transcription_model"),
            "whisper-1"
        );

        let style = sync_record(
            SyncGroupId::Styles,
            "phone-tone",
            serde_json::json!({
                "name": "Phone tone",
                "promptTemplate": "Write like a friend.",
                "sortOrder": 3,
            }),
        );
        store
            .apply_push(SyncGroupId::Styles, &[style])
            .await
            .expect("style");
        let style_row =
            sqlx::query("SELECT name, prompt_template FROM tones WHERE id = 'phone-tone'")
                .fetch_one(store.pool())
                .await
                .expect("style row");
        assert_eq!(style_row.get::<String, _>("name"), "Phone tone");

        let history = sync_record(
            SyncGroupId::History,
            "take-1",
            serde_json::json!({
                "transcript": "Hello from the phone",
                "timestamp": 1_700_000_000_000i64,
                "modelSize": "whisper-1",
            }),
        );
        store
            .apply_push(SyncGroupId::History, &[history])
            .await
            .expect("history");
        let history_row =
            sqlx::query("SELECT transcript, timestamp FROM transcriptions WHERE id = 'take-1'")
                .fetch_one(store.pool())
                .await
                .expect("history row");
        assert_eq!(
            history_row.get::<String, _>("transcript"),
            "Hello from the phone"
        );
        assert_eq!(history_row.get::<i64, _>("timestamp"), 1_700_000_000_000);

        let chat = vec![
            sync_record(
                SyncGroupId::Chat,
                "conversation-1",
                serde_json::json!({
                    "recordType": "conversation",
                    "title": "Phone chat",
                    "createdAt": 10,
                    "updatedAt": 20,
                }),
            ),
            sync_record(
                SyncGroupId::Chat,
                "message-1",
                serde_json::json!({
                    "recordType": "message",
                    "conversationId": "conversation-1",
                    "role": "user",
                    "text": "Hi",
                    "createdAt": 11,
                }),
            ),
        ];
        store
            .apply_push(SyncGroupId::Chat, &chat)
            .await
            .expect("chat");
        let message = sqlx::query("SELECT content FROM chat_messages WHERE id = 'message-1'")
            .fetch_one(store.pool())
            .await
            .expect("message");
        assert_eq!(message.get::<String, _>("content"), "Hi");

        let usage = sync_record(
            SyncGroupId::Usage,
            "event-1",
            serde_json::json!({
                "localDate": "2026-01-01",
                "wordCount": 12,
                "source": "live",
            }),
        );
        store
            .apply_push(SyncGroupId::Usage, &[usage.clone(), usage])
            .await
            .expect("usage");
        let total: i64 = sqlx::query_scalar(
            "SELECT word_count FROM daily_word_activity WHERE local_date = '2026-01-01'",
        )
        .fetch_one(store.pool())
        .await
        .expect("usage total");
        assert_eq!(total, 12, "replaying a usage event must not double count");

        let target = sync_record(
            SyncGroupId::Targets,
            "app-1",
            serde_json::json!({"name": "Slack", "createdAt": "2026-01-01T00:00:00Z"}),
        );
        store
            .apply_push(SyncGroupId::Targets, &[target])
            .await
            .expect("target");
        let target_row = sqlx::query("SELECT name FROM link_targets WHERE id = 'app-1'")
            .fetch_one(store.pool())
            .await
            .expect("target row");
        assert_eq!(target_row.get::<String, _>("name"), "Slack");

        let agent = sync_record(
            SyncGroupId::Agent,
            "user",
            serde_json::json!({
                "agentMode": "local",
                "agentMaxIterations": 8,
                "agentPermissionTimeoutMs": 30_000,
            }),
        );
        store
            .apply_push(SyncGroupId::Agent, &[agent])
            .await
            .expect("agent");
        let agent_row = sqlx::query(
            "SELECT agent_mode, agent_max_iterations, agent_permission_timeout_ms
             FROM user_preferences WHERE user_id = ?1",
        )
        .bind(LOCAL_USER_ID)
        .fetch_one(store.pool())
        .await
        .expect("agent row");
        assert_eq!(agent_row.get::<String, _>("agent_mode"), "local");
        assert_eq!(agent_row.get::<i64, _>("agent_max_iterations"), 8);
        assert_eq!(
            agent_row.get::<i64, _>("agent_permission_timeout_ms"),
            30_000
        );
    }

    #[tokio::test]
    async fn profile_projection_preserves_untouched_fields() {
        let store = full_store().await;
        store.ensure_host_identity().await.expect("identity");
        let first = sync_record(
            SyncGroupId::Profile,
            "phone-profile-a",
            serde_json::json!({
                "name": "Ada",
                "bio": "Engineer",
                "preferredLanguage": "en",
                "company": "Analytical Engines",
                "selectedToneId": "tone",
            }),
        );
        store
            .apply_push(SyncGroupId::Profile, &[first])
            .await
            .expect("first profile");
        let second = sync_record(
            SyncGroupId::Profile,
            "phone-profile-b",
            serde_json::json!({
                "name": "Ada Lovelace",
                "preferredLanguage": "",
                "company": "",
                "selectedToneId": "",
            }),
        );
        store
            .apply_push(SyncGroupId::Profile, &[second])
            .await
            .expect("second profile");
        let row = sqlx::query(
            "SELECT name, bio, preferred_language, company, selected_tone_id
             FROM user_profiles WHERE id = ?1",
        )
        .bind(LOCAL_USER_ID)
        .fetch_one(store.pool())
        .await
        .expect("profile row");
        assert_eq!(row.get::<String, _>("name"), "Ada Lovelace");
        assert_eq!(row.get::<String, _>("bio"), "Engineer");
        assert_eq!(row.get::<String, _>("preferred_language"), "en");
        assert_eq!(row.get::<String, _>("company"), "Analytical Engines");
        assert_eq!(row.get::<String, _>("selected_tone_id"), "tone");
        let cleared = sync_record(
            SyncGroupId::Profile,
            "phone-profile-c",
            serde_json::json!({"name": "Ada Lovelace", "bio": ""}),
        );
        store
            .apply_push(SyncGroupId::Profile, &[cleared])
            .await
            .expect("cleared profile");
        let row = sqlx::query("SELECT bio FROM user_profiles WHERE id = ?1")
            .bind(LOCAL_USER_ID)
            .fetch_one(store.pool())
            .await
            .expect("cleared profile row");
        assert_eq!(row.get::<String, _>("bio"), "");
    }

    #[tokio::test]
    async fn projection_rejects_invalid_payloads() {
        let store = full_store().await;
        store.ensure_host_identity().await.expect("identity");
        let invalid = vec![
            sync_record(
                SyncGroupId::Profile,
                "bad-profile",
                serde_json::json!({"bio": "x"}),
            ),
            sync_record(
                SyncGroupId::History,
                "bad-history",
                serde_json::json!({"timestamp": 1}),
            ),
            sync_record(
                SyncGroupId::Usage,
                "bad-usage",
                serde_json::json!({"localDate": "01-01-2026", "wordCount": 1, "source": "live"}),
            ),
            sync_record(
                SyncGroupId::Styles,
                "bad-style",
                serde_json::json!({"name": "Empty", "promptTemplate": ""}),
            ),
        ];
        for record in invalid {
            let (applied, rejected) = store
                .apply_push(record.group_id, std::slice::from_ref(&record))
                .await
                .expect("push");
            assert_eq!(applied, 0);
            assert_eq!(rejected, vec![record.id]);
        }
        let profile_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_profiles")
            .fetch_one(store.pool())
            .await
            .expect("profile count");
        assert_eq!(profile_count, 0);
        let history_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
            .fetch_one(store.pool())
            .await
            .expect("history count");
        assert_eq!(history_count, 0);
    }

    #[tokio::test]
    async fn backfill_exports_existing_rows() {
        let store = full_store().await;
        store.ensure_host_identity().await.expect("identity");
        sqlx::query("INSERT INTO user_profiles (id, name, bio) VALUES ('user', 'Ada', 'Engineer')")
            .execute(store.pool())
            .await
            .expect("profile");
        sqlx::query(
            "INSERT INTO api_keys (id, name, provider, created_at, salt, key_hash,
                key_ciphertext) VALUES ('key', 'Work', 'openai', 1, 's', 'h', 'cipher')",
        )
        .execute(store.pool())
        .await
        .expect("provider");
        sqlx::query(
            "INSERT INTO tones (id, name, prompt_template, created_at) VALUES ('tone', 'Formal', 'Be formal.', 1)",
        )
        .execute(store.pool())
        .await
        .expect("tone");
        sqlx::query(
            "INSERT INTO transcriptions (id, transcript, timestamp) VALUES ('take', 'Hello', 1)",
        )
        .execute(store.pool())
        .await
        .expect("history");
        sqlx::query(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c', 'Chat', 1, 1)",
        )
        .execute(store.pool())
        .await
        .expect("conversation");
        sqlx::query(
            "INSERT INTO chat_messages (id, conversation_id, role, content, created_at)
             VALUES ('m', 'c', 'user', 'Hi', 1)",
        )
        .execute(store.pool())
        .await
        .expect("message");
        sqlx::query(
            "INSERT INTO daily_word_activity_events (event_id, local_date, word_count, source)
             VALUES ('e', '2026-01-01', 3, 'live')",
        )
        .execute(store.pool())
        .await
        .expect("usage");
        sqlx::query(
            "INSERT INTO app_targets (id, name, created_at) VALUES ('app', 'Slack', '2026-01-01T00:00:00Z')",
        )
        .execute(store.pool())
        .await
        .expect("target");

        sqlx::query("DELETE FROM link_sync_records")
            .execute(store.pool())
            .await
            .expect("clear captured records");
        let written = store.backfill_all().await.expect("backfill");
        assert_eq!(written, 8);
        let (profile, _, _) = store.pull(SyncGroupId::Profile, None, 10).await.unwrap();
        assert_eq!(profile.len(), 1);
        let (providers, _, _) = store.pull(SyncGroupId::Providers, None, 10).await.unwrap();
        assert_eq!(providers.len(), 1);
        assert!(!serde_json::to_string(&providers[0].payload)
            .unwrap()
            .contains("cipher"));
        let (chat, _, _) = store.pull(SyncGroupId::Chat, None, 10).await.unwrap();
        assert_eq!(chat.len(), 2);
        let (usage, _, _) = store.pull(SyncGroupId::Usage, None, 10).await.unwrap();
        assert_eq!(usage.len(), 1);
    }
}
