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
            apply_term_projection(&mut tx, &record.id, &projection).await?;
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
        sqlx::raw_sql(include_str!("../../db/migrations/102_link_v2_host.sql"))
            .execute(&pool)
            .await
            .expect("schema");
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
}
