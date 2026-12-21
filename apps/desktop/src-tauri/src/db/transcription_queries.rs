use sqlx::{sqlite::SqliteRow, Row, Sqlite, SqlitePool, Transaction};

use crate::domain::{Transcription, TranscriptionAudioSnapshot};

/// The one retention policy for persisted History.
///
/// The newest this-many rows by `(timestamp, id)` survive; every older row is
/// deleted with its managed audio. Audio retention is not a second, separately
/// maintained limit: a row past this window is gone, so there is no "kept the
/// transcript, dropped the audio" state to drift out of step with it.
pub const MAX_RETAINED_TRANSCRIPTIONS: i64 = 20;

/// How many failed-transcription rows keep their audio ahead of the retention
/// window. Each one is a recording the person can still retry, so the number is
/// generous enough to cover a run of outages and small enough that a permanently
/// broken provider cannot fill the disk.
pub const MAX_PENDING_RECOVERY_TRANSCRIPTIONS: i64 = 10;

/// What one insert committed: the stored row plus the ids the retention window
/// pushed out in the same transaction.
///
/// The evicted ids travel back to the renderer because the caller that inserted
/// the row is also the only one that can drop those rows from the live list.
/// Waiting for a remount to notice is what the retention limit exists to stop.
#[derive(Debug)]
pub struct InsertedTranscription {
    pub transcription: Transcription,
    pub evicted_ids: Vec<String>,
}

/// Every `transcriptions` column, in the order the INSERT binds its `?N`
/// placeholders and the SELECT reads them.
///
/// All three statements in this file are generated from this list, so a column
/// can never be added to the writer and forgotten by the reader (or vice
/// versa).
const TRANSCRIPTION_COLUMNS: &[&str] = &[
    "id",
    "transcript",
    "timestamp",
    "audio_path",
    "audio_duration_ms",
    "model_size",
    "inference_device",
    "raw_transcript",
    "sanitized_transcript",
    "transcription_prompt",
    "post_process_prompt",
    "transcription_api_key_id",
    "post_process_api_key_id",
    "transcription_mode",
    "post_process_mode",
    "post_process_device",
    "post_process_model",
    "post_process_provider",
    "post_process_failed",
    "post_process_error",
    "transcription_duration_ms",
    "postprocess_duration_ms",
    "warnings_json",
    "remote_status",
    "remote_device_id",
    "post_process_fallback",
    "post_process_edit_failed",
    "post_process_edit_failure_count",
    "post_process_edit_auto_retry_used",
    "post_process_edit_retry_tone_id",
    "post_process_edit_retry_language_code",
    "post_process_edit_retry_claim_count",
    "recording_duration_ms",
    "recovery_pending",
];

fn transcription_column_list() -> String {
    TRANSCRIPTION_COLUMNS.join(",\n                 ")
}

/// `?1, ?2, ... ?n` for a positional bind of `count` values.
fn positional_placeholders(count: usize) -> String {
    (1..=count)
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The UPDATE's `SET` list: every column but the `id` the WHERE clause keys on,
/// each bound to the placeholder it holds in [`TRANSCRIPTION_COLUMNS`]. The
/// offset is one because `id` itself is `?1`.
fn transcription_update_assignments() -> String {
    TRANSCRIPTION_COLUMNS
        .iter()
        .enumerate()
        .skip(1)
        .map(|(index, column)| format!("{column} = ?{}", index + 1))
        .collect::<Vec<_>>()
        .join(",\n             ")
}

/// Binds every transcription field onto `query`, in [`TRANSCRIPTION_COLUMNS`]
/// order.
///
/// The INSERT and the UPDATE bind the identical transcription values, so they
/// share this one chain. A field added to one writer and not the other used to
/// be a silent, per-path data loss.
fn bind_transcription_fields<'q>(
    query: sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
    transcription: &'q Transcription,
) -> sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
    query
        .bind(&transcription.id)
        .bind(&transcription.transcript)
        .bind(transcription.timestamp)
        .bind(
            transcription
                .audio
                .as_ref()
                .map(|audio| audio.file_path.as_str()),
        )
        .bind(transcription.audio.as_ref().map(|audio| audio.duration_ms))
        .bind(transcription.model_size.as_deref())
        .bind(transcription.inference_device.as_deref())
        .bind(transcription.raw_transcript.as_deref())
        .bind(transcription.sanitized_transcript.as_deref())
        .bind(transcription.transcription_prompt.as_deref())
        .bind(transcription.post_process_prompt.as_deref())
        .bind(transcription.transcription_api_key_id.as_deref())
        .bind(transcription.post_process_api_key_id.as_deref())
        .bind(transcription.transcription_mode.as_deref())
        .bind(transcription.post_process_mode.as_deref())
        .bind(transcription.post_process_device.as_deref())
        .bind(transcription.post_process_model.as_deref())
        .bind(transcription.post_process_provider.as_deref())
        .bind(transcription.post_process_failed)
        .bind(transcription.post_process_error.as_deref())
        .bind(transcription.transcription_duration_ms)
        .bind(transcription.postprocess_duration_ms)
        .bind(serialize_warnings(&transcription.warnings))
        .bind(transcription.remote_status.as_deref())
        .bind(transcription.remote_device_id.as_deref())
        .bind(transcription.post_process_fallback)
        .bind(transcription.post_process_edit_failed)
        .bind(transcription.post_process_edit_failure_count)
        .bind(transcription.post_process_edit_auto_retry_used)
        .bind(transcription.post_process_edit_retry_tone_id.as_deref())
        .bind(
            transcription
                .post_process_edit_retry_language_code
                .as_deref(),
        )
        .bind(transcription.post_process_edit_retry_claim_count)
        .bind(transcription.recording_duration_ms)
        .bind(transcription.recovery_pending)
}

fn serialize_warnings(warnings: &Option<Vec<String>>) -> Option<String> {
    warnings
        .as_ref()
        .and_then(|list| serde_json::to_string(list).ok())
}

fn row_to_transcription(row: SqliteRow) -> Result<Transcription, sqlx::Error> {
    let audio_path: Option<String> = row.try_get("audio_path")?;
    let audio_duration: Option<i64> = row.try_get("audio_duration_ms")?;
    let warnings_json: Option<String> = row.try_get("warnings_json")?;

    let audio = audio_path.map(|file_path| TranscriptionAudioSnapshot {
        file_path,
        duration_ms: audio_duration.unwrap_or_default(),
    });
    let warnings = warnings_json.and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok());
    let remote_status: Option<String> = row.try_get("remote_status")?;
    let remote_device_id: Option<String> = row.try_get("remote_device_id")?;

    Ok(Transcription {
        id: row.get::<String, _>("id"),
        transcript: row.get::<String, _>("transcript"),
        timestamp: row.get::<i64, _>("timestamp"),
        audio,
        recording_duration_ms: row.try_get("recording_duration_ms")?,
        model_size: row.try_get::<Option<String>, _>("model_size")?,
        inference_device: row.try_get::<Option<String>, _>("inference_device")?,
        raw_transcript: row.try_get::<Option<String>, _>("raw_transcript")?,
        sanitized_transcript: row.try_get::<Option<String>, _>("sanitized_transcript")?,
        transcription_prompt: row.try_get::<Option<String>, _>("transcription_prompt")?,
        post_process_prompt: row.try_get::<Option<String>, _>("post_process_prompt")?,
        transcription_api_key_id: row.try_get::<Option<String>, _>("transcription_api_key_id")?,
        post_process_api_key_id: row.try_get::<Option<String>, _>("post_process_api_key_id")?,
        transcription_mode: row.try_get::<Option<String>, _>("transcription_mode")?,
        post_process_mode: row.try_get::<Option<String>, _>("post_process_mode")?,
        post_process_device: row.try_get::<Option<String>, _>("post_process_device")?,
        post_process_model: row.try_get::<Option<String>, _>("post_process_model")?,
        post_process_provider: row.try_get::<Option<String>, _>("post_process_provider")?,
        post_process_failed: row.try_get::<Option<bool>, _>("post_process_failed")?,
        post_process_edit_failed: row.try_get::<Option<bool>, _>("post_process_edit_failed")?,
        post_process_edit_failure_count: row
            .try_get::<Option<i64>, _>("post_process_edit_failure_count")?,
        post_process_edit_auto_retry_used: row
            .try_get::<Option<bool>, _>("post_process_edit_auto_retry_used")?,
        post_process_edit_retry_tone_id: row
            .try_get::<Option<String>, _>("post_process_edit_retry_tone_id")?,
        post_process_edit_retry_language_code: row
            .try_get::<Option<String>, _>("post_process_edit_retry_language_code")?,
        post_process_edit_retry_claim_count: row
            .try_get::<Option<i64>, _>("post_process_edit_retry_claim_count")?,
        post_process_fallback: row.try_get::<Option<bool>, _>("post_process_fallback")?,
        post_process_error: row.try_get::<Option<String>, _>("post_process_error")?,
        transcription_duration_ms: row.try_get::<Option<i64>, _>("transcription_duration_ms")?,
        postprocess_duration_ms: row.try_get::<Option<i64>, _>("postprocess_duration_ms")?,
        warnings,
        remote_status,
        remote_device_id,
        recovery_pending: row.try_get::<Option<bool>, _>("recovery_pending")?,
    })
}

/// Delete enough of the oldest rows to bring the table down to the window, and
/// record each deleted row's snapshot for removal, in the caller's transaction.
///
/// The order is `(timestamp ASC, id ASC)`, so the newest
/// [`MAX_RETAINED_TRANSCRIPTIONS`] rows by `(timestamp DESC, id DESC)` survive.
/// The id tie-breaker matters: a batch of transcriptions that share a timestamp
/// (a migrated profile, a fast import loop) would otherwise have no defined
/// membership, so the same row could fall in and out of the window between two
/// passes.
///
/// The count is what is enforced, not a fixed window boundary. With a boundary,
/// a protected row sitting outside it would stop the pass from deleting
/// anything, because every candidate was protected. Counting instead lets the
/// pass delete the oldest row it may delete until the table is back at the
/// limit, so the only rows above it are protected ones.
///
/// `protected_ids` are rows the pass does not delete. Two kinds need it. A
/// manual deletion still inside its undo window has to survive, or Undo would
/// restore a row the next refresh then drops. The row being inserted is passed
/// by its own caller, so a record with an older timestamp than the window is
/// never discarded in the same transaction that saved it. Protected rows keep
/// the count above the limit until their deletions commit. The overage is
/// bounded by the size of that set, which is the ids a user deleted inside their
/// undo window plus the row being inserted, and the next pass brings the table
/// back once the timers expire.
///
/// Pending-recovery rows are protected as a class, not through
/// `protected_ids`: a failed transcription whose audio is waiting for a retry
/// must survive the next 20 dictations, or the outage costs the person the
/// recording. The protection is bounded to the newest
/// [`MAX_PENDING_RECOVERY_TRANSCRIPTIONS`] of them, so a provider that keeps
/// failing cannot pin storage forever.
///
/// The read is bounded: among the oldest
/// `excess + protected.len() + pending.len()` rows at most
/// `protected.len() + pending.len()` are protected, so those rows always contain
/// the `excess` deletions the pass needs.
///
/// The queue write is in the same transaction as the row deletion, and before
/// it. A row deleted without its queue entry is a `.wav` nothing can find
/// again, and an entry whose row survived points the sweep at a live
/// transcript's audio. `INSERT OR IGNORE` keeps an id that is already queued
/// without resetting the attempt count it has spent.
pub async fn enforce_transcription_retention(
    transaction: &mut Transaction<'_, Sqlite>,
    protected_ids: &[String],
) -> Result<Vec<String>, sqlx::Error> {
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions")
        .fetch_one(&mut **transaction)
        .await?;
    let excess = total - MAX_RETAINED_TRANSCRIPTIONS;
    if excess <= 0 {
        return Ok(Vec::new());
    }

    let protected: std::collections::HashSet<&str> = protected_ids
        .iter()
        .map(String::as_str)
        .filter(|id| !id.is_empty())
        .collect();

    // The newest pending rows are the ones a retry is most likely to reach, so
    // they are the ones kept when the class outgrows its bound. The rest are
    // ordinary rows again: evictable, and their snapshots queued for removal.
    let pending: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT id FROM transcriptions
         WHERE recovery_pending = 1
         ORDER BY timestamp DESC, id DESC
         LIMIT ?1",
    )
    .bind(MAX_PENDING_RECOVERY_TRANSCRIPTIONS)
    .fetch_all(&mut **transaction)
    .await?
    .into_iter()
    .collect();

    let read_limit = excess
        .saturating_add(i64::try_from(protected.len()).unwrap_or(i64::MAX))
        .saturating_add(i64::try_from(pending.len()).unwrap_or(i64::MAX));
    let oldest_first = sqlx::query(
        "SELECT id, audio_path
         FROM transcriptions
         ORDER BY timestamp ASC, id ASC
         LIMIT ?1",
    )
    .bind(read_limit)
    .fetch_all(&mut **transaction)
    .await?;

    let mut evicted = Vec::new();
    for row in oldest_first {
        if i64::try_from(evicted.len()).unwrap_or(i64::MAX) >= excess {
            break;
        }
        let id: String = row.get("id");
        if protected.contains(id.as_str()) || pending.contains(&id) {
            continue;
        }
        let audio_path: Option<String> = row.try_get("audio_path")?;
        if audio_path.is_some_and(|path| !path.is_empty()) {
            sqlx::query("INSERT OR IGNORE INTO pending_audio_deletions (id) VALUES (?1)")
                .bind(&id)
                .execute(&mut **transaction)
                .await?;
        }
        sqlx::query("DELETE FROM transcriptions WHERE id = ?1")
            .bind(&id)
            .execute(&mut **transaction)
            .await?;
        evicted.push(id);
    }

    Ok(evicted)
}

pub async fn insert_transcription(
    pool: SqlitePool,
    transcription: &Transcription,
    protected_ids: &[String],
) -> Result<InsertedTranscription, sqlx::Error> {
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    let mut transaction = pool.begin().await?;
    bind_transcription_fields(
        sqlx::query(&format!(
            "INSERT INTO transcriptions ({})
         VALUES ({})",
            transcription_column_list(),
            positional_placeholders(TRANSCRIPTION_COLUMNS.len()),
        )),
        transcription,
    )
    .execute(&mut *transaction)
    .await?;

    crate::db::daily_activity_queries::record_transcription_usage(&mut transaction, transcription)
        .await?;
    // Inside the insert's own transaction, so SQLite cannot be left holding an
    // over-limit collection between a committed write and a later sweep. Usage
    // is recorded above and never decremented here: the daily totals and
    // profile counters describe what the user dictated, not what History still
    // holds.
    let evicted_ids = enforce_transcription_retention(&mut transaction, protected_ids).await?;
    transaction.commit().await?;

    Ok(InsertedTranscription {
        transcription: transcription.clone(),
        evicted_ids,
    })
}

pub async fn fetch_transcriptions(
    pool: SqlitePool,
    limit: u32,
    offset: u32,
) -> Result<Vec<Transcription>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {}
         FROM transcriptions
         ORDER BY timestamp DESC, id DESC
         LIMIT ?1 OFFSET ?2",
        transcription_column_list(),
    ))
    .bind(limit as i64)
    .bind(offset as i64)
    .fetch_all(&pool)
    .await?;

    let mut transcriptions = Vec::with_capacity(rows.len());

    for row in rows {
        transcriptions.push(row_to_transcription(row)?);
    }

    Ok(transcriptions)
}

/// The `UPDATE` statement [`update_transcription`] runs.
///
/// Shared with the test that pins the single-statement shape, so the test reads
/// the string the caller actually executes. A test that formats its own copy
/// asserts only that its own copy is well formed, and therefore keeps passing
/// when the caller is reverted to the `UPDATE`-then-`SELECT` pair the test is
/// named against -- a regression guard that cannot fail.
fn transcription_update_sql() -> String {
    format!(
        "UPDATE transcriptions
         SET {}
         WHERE id = ?1
         RETURNING {}",
        transcription_update_assignments(),
        transcription_column_list(),
    )
}

fn transcription_append_warnings_sql() -> &'static str {
    "UPDATE transcriptions
     SET warnings_json = (
         SELECT json_group_array(value)
         FROM (
             SELECT existing.value AS value,
                    0 AS source_order,
                    CAST(existing.key AS INTEGER) AS item_order
             FROM json_each(
                 CASE
                     WHEN json_valid(transcriptions.warnings_json) THEN
                         CASE
                             WHEN json_type(transcriptions.warnings_json) = 'array'
                                 AND NOT EXISTS (
                                     SELECT 1
                                     FROM json_each(transcriptions.warnings_json) AS item
                                     WHERE item.type <> 'text'
                                 )
                             THEN transcriptions.warnings_json
                             ELSE '[]'
                         END
                     ELSE '[]'
                 END
             ) AS existing
             UNION ALL
             SELECT appended.value AS value,
                    1 AS source_order,
                    CAST(appended.key AS INTEGER) AS item_order
             FROM json_each(?1) AS appended
             ORDER BY source_order, item_order
         )
     )
     WHERE id = ?2
     RETURNING warnings_json"
}

/// Update one row and return it as stored.
///
/// The read is `RETURNING`, not a follow-up `SELECT`. On the shared pool
/// (`max_connections(5)`) the previous `UPDATE`-then-`SELECT` pair left a window
/// between the two statements in which another writer's whole-row `UPDATE` could
/// commit, and this call would then hand back that writer's values as its own
/// success. `RETURNING` makes the write and the read one atomic statement, so
/// the row returned is the row this call wrote and no interleaving is possible.
pub async fn update_transcription(
    pool: SqlitePool,
    transcription: &Transcription,
) -> Result<Transcription, sqlx::Error> {
    // Backfill snapshots the transcript and records its usage under the same
    // lock. Serialize edits too, so an edit cannot commit between that read and
    // event insert and leave a stale count that future backfills cannot repair.
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    let sql = transcription_update_sql();
    let row = bind_transcription_fields(sqlx::query(&sql), transcription)
        .fetch_optional(&pool)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;

    row_to_transcription(row)
}

pub async fn append_transcription_warnings(
    pool: SqlitePool,
    id: &str,
    warnings: &[String],
) -> Result<Vec<String>, sqlx::Error> {
    if warnings.is_empty() {
        return Ok(Vec::new());
    }

    let warnings_json = serde_json::to_string(warnings)
        .map_err(|error| sqlx::Error::Protocol(error.to_string()))?;
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    let row = sqlx::query(transcription_append_warnings_sql())
        .bind(warnings_json)
        .bind(id)
        .fetch_optional(&pool)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;
    let warnings_json: String = row.try_get("warnings_json")?;

    serde_json::from_str(&warnings_json).map_err(|error| sqlx::Error::Protocol(error.to_string()))
}

pub async fn delete_transcription(pool: SqlitePool, id: &str) -> Result<(), sqlx::Error> {
    // Keep deletion ordered with backfill's read-and-insert window. A completed
    // deletion before backfill starts stays uncounted; a backfill that wins the
    // lock records the real activity before history is removed.
    let _activity_write_guard = crate::db::daily_activity_queries::lock_activity_writes().await;
    sqlx::query(
        "DELETE FROM transcriptions
         WHERE id = ?1",
    )
    .bind(id)
    .execute(&pool)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        append_transcription_warnings, bind_transcription_fields, delete_transcription,
        enforce_transcription_retention, fetch_transcriptions, insert_transcription,
        positional_placeholders, transcription_column_list, update_transcription,
        MAX_PENDING_RECOVERY_TRANSCRIPTIONS, MAX_RETAINED_TRANSCRIPTIONS,
    };
    use crate::db::daily_activity_queries::fetch_daily_activity;
    use crate::db::user_queries::{fetch_user, upsert_user};
    use crate::domain::{Transcription, User};
    use chrono::TimeZone;
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::{Row, SqlitePool};

    #[tokio::test]
    async fn recording_duration_survives_create_update_and_reload_without_audio() {
        let pool = transcription_pool("duration").await;
        let mut row = transcription("duration", "hello world");
        row.recording_duration_ms = Some(12_345);
        let created = insert_transcription(pool.clone(), &row, &[])
            .await
            .expect("insert")
            .transcription;
        assert_eq!(created.recording_duration_ms, Some(12_345));
        row.transcript = "edited text".to_string();
        let updated = update_transcription(pool.clone(), &row)
            .await
            .expect("update");
        assert_eq!(updated.recording_duration_ms, Some(12_345));
        let rows = fetch_transcriptions(pool, 10, 0).await.expect("reload");
        assert_eq!(rows[0].recording_duration_ms, Some(12_345));
        assert!(rows[0].audio.is_none());
    }

    #[tokio::test]
    async fn recovery_pending_round_trips_and_clears_when_the_retry_writes_text() {
        let pool = transcription_pool("pending-round-trip").await;
        let mut row = transcription("pending", "[Transcription Failed]");
        row.recovery_pending = Some(true);
        row.audio = Some(crate::domain::TranscriptionAudioSnapshot {
            file_path: "/audio/pending.wav".to_string(),
            duration_ms: 1_500,
        });
        insert_transcription(pool.clone(), &row, &[])
            .await
            .expect("insert");
        let reloaded = fetch_transcriptions(pool.clone(), 10, 0)
            .await
            .expect("reload");
        assert_eq!(reloaded[0].recovery_pending, Some(true));

        row.recovery_pending = None;
        row.transcript = "the words the retry recovered".to_string();
        update_transcription(pool.clone(), &row)
            .await
            .expect("update");
        let retried = fetch_transcriptions(pool, 10, 0).await.expect("reload");
        assert_eq!(retried[0].recovery_pending, None);
    }

    /// The column arrives on an installation that already holds rows. Those rows
    /// predate the marker, so the upgrade has to read them as ordinary History
    /// entries: visible, and evictable when the window fills.
    #[tokio::test]
    async fn an_upgrade_reads_rows_written_before_the_column_as_not_pending() {
        let name = format!(
            "file:mau-transcriptions-upgrade-pending-{}?mode=memory&cache=shared",
            std::process::id()
        );
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect(&name)
            .await
            .expect("shared in-memory pool must open");
        let marker = crate::db::migrations()
            .into_iter()
            .position(|migration| migration.description == "recovery_pending")
            .expect("the recovery marker migration must be registered");
        for migration in crate::db::migrations().into_iter().take(marker) {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .expect("the schema before the marker must apply");
        }
        sqlx::query(
            "INSERT INTO transcriptions (id, transcript, timestamp, audio_path)
             VALUES ('legacy', 'spoken', 1, '/audio/legacy.wav')",
        )
        .execute(&pool)
        .await
        .expect("a row written before the upgrade must insert");
        for migration in crate::db::migrations().into_iter().skip(marker) {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .expect("the marker migration must apply over existing rows");
        }

        let rows = fetch_transcriptions(pool, 10, 0).await.expect("reload");
        assert_eq!(rows.len(), 1, "the upgrade must keep the row it found");
        assert_eq!(
            rows[0].recovery_pending, None,
            "a row written before the marker is not a retry waiting for audio"
        );
    }

    #[tokio::test]
    async fn retention_keeps_a_pending_recovery_row_it_would_otherwise_evict() {
        let pool = transcription_pool("pending-retention").await;
        let mut pending = transcription("pending", "[Transcription Failed]");
        pending.timestamp = 1;
        pending.recovery_pending = Some(true);
        pending.audio = Some(crate::domain::TranscriptionAudioSnapshot {
            file_path: "/audio/pending.wav".to_string(),
            duration_ms: 1_500,
        });
        insert_transcription(pool.clone(), &pending, &[])
            .await
            .expect("insert pending");

        for index in 0..MAX_RETAINED_TRANSCRIPTIONS {
            let mut row = transcription(&format!("row-{index}"), "text");
            row.timestamp = 10 + index;
            insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert filler");
        }

        let ids: Vec<String> = fetch_transcriptions(pool, 100, 0)
            .await
            .expect("reload")
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(ids.len(), MAX_RETAINED_TRANSCRIPTIONS as usize);
        assert!(
            ids.contains(&"pending".to_string()),
            "the failed recording kept its row: {ids:?}"
        );
    }

    #[tokio::test]
    async fn retention_evicts_the_oldest_pending_rows_past_the_protected_bound() {
        let pool = transcription_pool("pending-bound").await;
        for index in 1..=MAX_PENDING_RECOVERY_TRANSCRIPTIONS + 2 {
            let mut row = transcription(&format!("pending-{index}"), "[Transcription Failed]");
            row.timestamp = index;
            row.recovery_pending = Some(true);
            insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert pending");
        }

        let filler = MAX_RETAINED_TRANSCRIPTIONS - MAX_PENDING_RECOVERY_TRANSCRIPTIONS + 1;
        for index in 0..filler {
            let mut row = transcription(&format!("row-{index}"), "text");
            row.timestamp = 1_000 + index;
            insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert filler");
        }

        let ids: Vec<String> = fetch_transcriptions(pool, 100, 0)
            .await
            .expect("reload")
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert!(
            !ids.contains(&"pending-1".to_string()) && !ids.contains(&"pending-2".to_string()),
            "the two oldest pending rows fall outside the bound: {ids:?}"
        );
        assert!(
            ids.contains(&format!(
                "pending-{}",
                MAX_PENDING_RECOVERY_TRANSCRIPTIONS + 2
            )),
            "the newest pending rows stay protected: {ids:?}"
        );
    }

    #[tokio::test]
    async fn upgrade_backfills_legacy_duration_without_changing_text_or_invalid_rows() {
        let pool = SqlitePool::connect("sqlite::memory:").await.expect("open");
        for migration in crate::db::migrations()
            .into_iter()
            .filter(|m| m.version < 99)
        {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .expect("previous schema");
        }
        for (id, duration) in [
            ("valid", Some(10_000_i64)),
            ("zero", Some(0)),
            ("negative", Some(-1)),
            ("missing", None),
        ] {
            sqlx::query("INSERT INTO transcriptions (id, transcript, timestamp, audio_duration_ms) VALUES (?1, 'one two', 1, ?2)")
                .bind(id).bind(duration).execute(&pool).await.expect("legacy row");
        }
        for migration in crate::db::migrations()
            .into_iter()
            .filter(|m| m.version >= 99)
        {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .expect("upgrade");
        }
        let rows = fetch_transcriptions(pool, 10, 0)
            .await
            .expect("read upgraded rows");
        assert_eq!(rows.len(), 4);
        for row in rows {
            assert_eq!(row.transcript, "one two");
            assert_eq!(
                row.recording_duration_ms,
                if row.id == "valid" {
                    Some(10_000)
                } else {
                    None
                }
            );
            assert!(row.audio.is_none());
        }
    }

    fn user(month: &str) -> User {
        serde_json::from_value(serde_json::json!({
            "id": "local-user-id",
            "name": "Test",
            "bio": "",
            "onboarded": true,
            "wordsThisMonth": 0,
            "wordsThisMonthMonth": month,
            "wordsTotal": 0,
        }))
        .expect("deserialize test user")
    }

    fn transcription(id: &str, transcript: &str) -> Transcription {
        Transcription {
            id: id.to_string(),
            transcript: transcript.to_string(),
            timestamp: 1_700_000_000_000,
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
        }
    }

    /// A pool over a *shared-cache* in-memory database, at the production
    /// connection count, carrying the real migrated schema.
    ///
    /// The schema is built by [`crate::db::migrations`] rather than a
    /// hand-written `CREATE TABLE`. A fixture that re-declares the table drifts
    /// silently: it had `sanitized_transcript` ninth where migration 069 puts it
    /// nineteenth, and `post_process_model` seventeenth where 069 puts it
    /// twenty-fifth, because it was copied from `TRANSCRIPTION_COLUMNS` — the
    /// *binding* order, which is not the physical one. Any future column renamed
    /// or reordered in a migration would keep passing against the hand-written
    /// table. Applying the migrations is the same thing `preferences_queries.rs`
    /// does, and it makes the table under test the table production gets.
    ///
    /// A bare `sqlite::memory:` DSN gives every pooled connection its own
    /// private database, so with `max_connections(5)` the schema would land on
    /// one connection and every later query would hit a different, empty one.
    /// `cache=shared` is what makes the five connections one database, which is
    /// the whole point: `max_connections(1)` would serialise the statements onto
    /// one connection and hide exactly the interleaving the race test below
    /// exists to catch.
    ///
    /// The database name is unique per call because a shared-cache in-memory
    /// database is process-global by name; a fixed name would let these tests
    /// run in parallel and see each other's tables.
    async fn transcription_pool(label: &str) -> SqlitePool {
        static NEXT_DATABASE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let serial = NEXT_DATABASE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let name = format!(
            "file:mau-transcriptions-{label}-{}-{serial}?mode=memory&cache=shared",
            std::process::id()
        );
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect(&name)
            .await
            .expect("shared in-memory pool must open");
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
    async fn insert_commits_usage_with_local_history_but_skips_remote_and_failed_rows() {
        let pool = transcription_pool("insert-usage").await;
        let saved = transcription("live-local", "hello world");
        let local_date = chrono::Local
            .timestamp_millis_opt(saved.timestamp)
            .single()
            .expect("valid local timestamp")
            .format("%Y-%m-%d")
            .to_string();
        upsert_user(pool.clone(), &user(&local_date[..7]))
            .await
            .expect("seed profile");

        insert_transcription(pool.clone(), &saved, &[])
            .await
            .expect("insert local transcription and meter");
        let mut remote = transcription("remote-copy", "remote words");
        remote.remote_status = Some("received".to_string());
        insert_transcription(pool.clone(), &remote, &[])
            .await
            .expect("insert remote transcription without metering");
        let failed = transcription("failed-local", "[Transcription Failed]");
        insert_transcription(pool.clone(), &failed, &[])
            .await
            .expect("insert failed marker without metering");

        let usage: (String, i64, String) = sqlx::query_as(
            "SELECT local_date, word_count, source FROM daily_word_activity_events
             WHERE event_id = 'live-local'",
        )
        .fetch_one(&pool)
        .await
        .expect("read the live usage event");
        assert_eq!(usage, (local_date.clone(), 2, "live".to_string()));

        let event_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM daily_word_activity_events")
                .fetch_one(&pool)
                .await
                .expect("count usage events");
        assert_eq!(event_count, 1);

        let activity = fetch_daily_activity(pool.clone(), &local_date, &local_date)
            .await
            .expect("read daily activity");
        assert_eq!(activity.len(), 1);
        assert_eq!(activity[0].word_count, 2);
        let profile = fetch_user(pool)
            .await
            .expect("read profile")
            .expect("profile exists");
        assert_eq!(profile.words_total, 2);
        assert_eq!(profile.words_this_month, 2);
    }

    #[tokio::test]
    async fn insert_without_a_profile_still_saves_history_for_later_backfill() {
        let pool = transcription_pool("insert-without-profile").await;
        let transcription = transcription("no-profile", "saved words");

        insert_transcription(pool.clone(), &transcription, &[])
            .await
            .expect("history must not depend on a profile row");

        let saved: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions WHERE id = 'no-profile'")
                .fetch_one(&pool)
                .await
                .expect("read saved history count");
        let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM daily_word_activity_events")
            .fetch_one(&pool)
            .await
            .expect("read event count");
        assert_eq!(saved, 1);
        assert_eq!(events, 0);
    }

    #[tokio::test]
    async fn append_warnings_preserves_the_current_row_and_json_strings() {
        let pool = transcription_pool("append-warnings").await;
        let mut saved = transcription("warning-row", "before edit");
        saved.warnings = Some(vec!["existing warning".to_string()]);
        saved.remote_status = Some("sent".to_string());
        saved.remote_device_id = Some("receiver-1".to_string());
        insert_transcription(pool.clone(), &saved, &[])
            .await
            .expect("insert the original row");

        let mut edited = saved.clone();
        edited.transcript = "latest edited transcript".to_string();
        edited.raw_transcript = Some("latest raw transcript".to_string());
        edited.model_size = Some("current-model".to_string());
        update_transcription(pool.clone(), &edited)
            .await
            .expect("save the newer transcription values");

        let additions = vec![
            r#"delivery said "failed""#.to_string(),
            r"line\break".to_string(),
        ];
        let returned = append_transcription_warnings(pool.clone(), &edited.id, &additions)
            .await
            .expect("append warnings to the current row");
        let expected = vec![
            "existing warning".to_string(),
            r#"delivery said "failed""#.to_string(),
            r"line\break".to_string(),
        ];
        assert_eq!(returned, expected);

        let stored = fetch_transcriptions(pool, 10, 0)
            .await
            .expect("read the appended row");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].transcript, "latest edited transcript");
        assert_eq!(
            stored[0].raw_transcript.as_deref(),
            Some("latest raw transcript")
        );
        assert_eq!(stored[0].model_size.as_deref(), Some("current-model"));
        assert_eq!(stored[0].remote_status.as_deref(), Some("sent"));
        assert_eq!(stored[0].remote_device_id.as_deref(), Some("receiver-1"));
        assert_eq!(stored[0].warnings, Some(expected));
    }

    #[tokio::test]
    async fn append_warnings_recovers_from_invalid_or_non_string_json() {
        let pool = transcription_pool("append-invalid-warnings").await;
        for (id, warnings_json) in [
            ("null-warnings", None),
            ("invalid-json", Some("not json")),
            ("wrong-shape", Some(r#"{"warning":"old"}"#)),
            ("wrong-item-type", Some(r#"[1,"old"]"#)),
        ] {
            insert_transcription(pool.clone(), &transcription(id, "keep me"), &[])
                .await
                .expect("insert a row for the JSON case");
            sqlx::query("UPDATE transcriptions SET warnings_json = ?1 WHERE id = ?2")
                .bind(warnings_json)
                .bind(id)
                .execute(&pool)
                .await
                .expect("seed the warnings JSON case");

            let returned =
                append_transcription_warnings(pool.clone(), id, &["new warning".to_string()])
                    .await
                    .expect("append over an invalid prior warning value");
            assert_eq!(returned, vec!["new warning".to_string()]);

            let stored = fetch_transcriptions(pool.clone(), 10, 0)
                .await
                .expect("read the appended row");
            let stored = stored
                .into_iter()
                .find(|transcription| transcription.id == id)
                .expect("row must still exist");
            assert_eq!(stored.transcript, "keep me");
            assert_eq!(stored.warnings, Some(vec!["new warning".to_string()]));
        }
    }

    #[tokio::test]
    async fn append_warnings_noops_for_empty_input_and_reports_missing_rows() {
        let pool = transcription_pool("append-empty-warnings").await;
        let mut saved = transcription("empty-warning-list", "unchanged");
        saved.warnings = Some(vec!["existing".to_string()]);
        insert_transcription(pool.clone(), &saved, &[])
            .await
            .expect("insert the row");

        let empty_result = append_transcription_warnings(pool.clone(), &saved.id, &[])
            .await
            .expect("empty append is a no-op");
        assert!(empty_result.is_empty());
        let unchanged = fetch_transcriptions(pool.clone(), 10, 0)
            .await
            .expect("read the unchanged row");
        assert_eq!(unchanged[0].transcript, "unchanged");
        assert_eq!(unchanged[0].warnings, saved.warnings);

        assert!(matches!(
            append_transcription_warnings(pool, "absent", &["new".to_string()]).await,
            Err(sqlx::Error::RowNotFound)
        ));
    }

    #[test]
    fn append_warnings_sql_updates_only_the_warning_column_in_one_statement() {
        let sql = super::transcription_append_warnings_sql();
        let statements = sql
            .split(';')
            .map(str::trim)
            .filter(|statement| !statement.is_empty())
            .count();
        assert_eq!(statements, 1, "expected one statement, got: {sql}");
        let update = sql.split("WHERE").next().expect("an update predicate");
        assert!(update.contains("SET warnings_json ="), "{sql}");
        assert!(!update.contains("transcript ="), "{sql}");
        assert!(sql.contains("json_group_array"), "{sql}");
        assert!(sql.contains("ORDER BY source_order, item_order"), "{sql}");
        assert!(sql.contains("RETURNING warnings_json"), "{sql}");
    }

    /// The returned row must be the row *this* call wrote.
    ///
    /// What protects that is not the concurrency here — it is that
    /// `update_transcription` writes and reads back in ONE statement, via
    /// `UPDATE ... RETURNING`. There is no window between a write and a
    /// subsequent `SELECT` for another writer to land in, because there is no
    /// subsequent `SELECT`. `the_write_and_the_read_back_are_one_statement` is
    /// what pins that, and it is the part that is actually decidable.
    ///
    /// The 400 concurrent rounds below are a soak, not the proof, and this
    /// comment used to claim they were the proof. They are not, and that was
    /// measured rather than assumed:
    ///
    ///   - replacing `tokio::join!` with two sequential awaits SURVIVES
    ///   - deleting writer B's `yield_now()` before its update SURVIVES
    ///
    /// Both leave the test green, which means no round actually interleaves the
    /// two writers at the point the hazard needs. Running the writers strictly
    /// one after another satisfies every assertion here just as well as running
    /// them concurrently, so these rounds would pass against an implementation
    /// that had no concurrency safety at all. They cannot be made to fail by
    /// removing the `yield_now()`, so the interleaving they appear to force is
    /// not one they force.
    ///
    /// What they are good for is real, just narrower: two writers on a
    /// five-connection shared-cache pool repeatedly contend for one row without
    /// deadlocking, erroring, or losing a write, 400 times over. Kept for that.
    ///
    /// The assertions are strict on purpose. Making them tolerate a
    /// `SQLITE_LOCKED` error was tried and reverted — see the note at the
    /// assertions — because it softens the one assertion here with teeth and the
    /// nondeterminism it was meant to absorb does not reproduce.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn update_returns_the_row_it_wrote_not_a_concurrent_writers_values() {
        let pool = transcription_pool("race").await;
        sqlx::query(
            "INSERT INTO transcriptions (id, transcript, timestamp) VALUES ('shared', 'seed', 1)",
        )
        .execute(&pool)
        .await
        .expect("seed row must be insertable");

        let writer_a = transcription("shared", "written-by-a");
        // The winning value has to be recognisable: `writer_b` is what the
        // assertion must never see come back out of writer A's own call.
        let writer_b_marker = "written-by-b";

        // Yield before each update so the two tasks are released together rather
        // than run start-to-finish. The property below is what makes that
        // meaningful: both results are inspected, so a round in which one writer
        // genuinely observed the other writer's row cannot pass unnoticed.
        for _ in 0..400 {
            let other = transcription("shared", writer_b_marker);
            let writer_a_copy = writer_a.clone();
            let writer_a_task = tokio::spawn({
                let pool = pool.clone();
                async move {
                    tokio::task::yield_now().await;
                    update_transcription(pool, &writer_a_copy).await
                }
            });
            let writer_b_task = tokio::spawn({
                let pool = pool.clone();
                async move {
                    tokio::task::yield_now().await;
                    update_transcription(pool, &other).await
                }
            });

            let (result_a, result_b) = tokio::join!(writer_a_task, writer_b_task);

            // Both writers are asserted. Inspecting only A left the test blind to
            // exactly the half of the round where B's call came back carrying
            // another writer's values — the binding was `_result_b`, which reads
            // as deliberate and is dropped without ever being looked at.
            //
            // The assertions are strict. Tolerating a lock error here was tried
            // and reverted: it weakens the one assertion that has teeth, and the
            // nondeterminism it was meant to absorb does not reproduce -- the
            // strict form passed 8 consecutive runs of all 400 rounds.
            let returned_a = result_a
                .expect("writer A task must not panic")
                .expect("writer A's update must succeed");
            assert_eq!(
                returned_a.transcript, "written-by-a",
                "update_transcription returned another writer's transcript as its own success"
            );

            let returned_b = result_b
                .expect("writer B task must not panic")
                .expect("writer B's update must succeed");
            assert_eq!(
                returned_b.transcript, writer_b_marker,
                "update_transcription returned another writer's transcript as its own success"
            );
        }
    }

    /// The mechanism that actually prevents one writer's values from being reported
    /// as another's: the write and the read-back are ONE statement.
    ///
    /// `UPDATE ... RETURNING` gives SQLite the row as part of the write, under the
    /// same lock. There is therefore no interval between "the row is written" and
    /// "the row is read" in which a second writer could land — the hazard the soak
    /// above is aimed at cannot occur, not because the race is unlikely but
    /// because the window does not exist.
    ///
    /// So this pins the window's absence structurally. It is decidable on every
    /// run and in every environment, which the concurrency approaches are not.
    #[test]
    fn the_write_and_the_read_back_are_one_statement() {
        // Read through the caller's helper on purpose. Formatting the statement
        // here would give this test its own copy to bless, and the assertions
        // below would still hold after a revert to UPDATE-then-SELECT.
        let sql = super::transcription_update_sql();

        let statements = sql
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .count();
        assert_eq!(
            statements, 1,
            "the update must be a single statement, or a concurrent writer has a window to land in: {sql}"
        );

        // A read-back would have to be a separate SELECT. There must not be one.
        let without_strings = sql.replace('\'', "");
        assert!(
            !without_strings.to_ascii_uppercase().contains("SELECT"),
            "the update must not read the row back in a second statement: {sql}"
        );
        assert!(
            without_strings.to_ascii_uppercase().contains("RETURNING"),
            "the row must come from the write itself, via RETURNING: {sql}"
        );
    }

    /// `UPDATE` must not report success for a row it did not touch.
    #[tokio::test]
    async fn update_reports_row_not_found_for_an_absent_row() {
        let pool = transcription_pool("case").await;

        let result = update_transcription(pool, &transcription("absent", "never stored")).await;

        assert!(
            matches!(result, Err(sqlx::Error::RowNotFound)),
            "an update that matched no row must not report a stored transcription"
        );
    }

    /// A plain update still round-trips every field it wrote.
    #[tokio::test]
    async fn update_round_trips_the_written_values() {
        let pool = transcription_pool("case").await;
        let mut stored = transcription("round-trip", "first");
        sqlx::query("INSERT INTO transcriptions (id, transcript, timestamp) VALUES (?1, ?2, ?3)")
            .bind(&stored.id)
            .bind(&stored.transcript)
            .bind(stored.timestamp)
            .execute(&pool)
            .await
            .expect("seed row must be insertable");

        stored.transcript = "second".to_string();
        stored.raw_transcript = Some("raw second".to_string());
        stored.post_process_edit_failed = Some(true);
        stored.post_process_edit_failure_count = Some(3);
        stored.post_process_edit_auto_retry_used = Some(true);
        stored.post_process_edit_retry_tone_id = Some("custom-tone".to_string());
        stored.post_process_edit_retry_language_code = Some("fr".to_string());
        stored.post_process_edit_retry_claim_count = Some(4);

        let returned = update_transcription(pool.clone(), &stored)
            .await
            .expect("a matching row must update");

        assert_eq!(returned.transcript, "second");
        assert_eq!(returned.raw_transcript.as_deref(), Some("raw second"));
        assert_eq!(returned.post_process_edit_failed, Some(true));
        assert_eq!(returned.post_process_edit_failure_count, Some(3));
        assert_eq!(returned.post_process_edit_auto_retry_used, Some(true));
        assert_eq!(
            returned.post_process_edit_retry_tone_id.as_deref(),
            Some("custom-tone")
        );
        assert_eq!(
            returned.post_process_edit_retry_language_code.as_deref(),
            Some("fr")
        );
        assert_eq!(returned.post_process_edit_retry_claim_count, Some(4));
        let read_back = fetch_transcriptions(pool, 10, 0)
            .await
            .expect("rows must be readable");
        assert_eq!(read_back.len(), 1);
        assert_eq!(read_back[0].transcript, "second");
        assert_eq!(read_back[0].post_process_edit_failed, Some(true));
        assert_eq!(read_back[0].post_process_edit_failure_count, Some(3));
        assert_eq!(read_back[0].post_process_edit_auto_retry_used, Some(true));
        assert_eq!(
            read_back[0].post_process_edit_retry_tone_id.as_deref(),
            Some("custom-tone")
        );
        assert_eq!(
            read_back[0]
                .post_process_edit_retry_language_code
                .as_deref(),
            Some("fr")
        );
        assert_eq!(read_back[0].post_process_edit_retry_claim_count, Some(4));
    }

    #[tokio::test]
    async fn delete_removes_only_the_named_row() {
        let pool = transcription_pool("case").await;
        for id in ["first", "second"] {
            sqlx::query(
                "INSERT INTO transcriptions (id, transcript, timestamp) VALUES (?1, ?2, 1)",
            )
            .bind(id)
            .bind(id)
            .execute(&pool)
            .await
            .expect("seed row must be insertable");
        }

        delete_transcription(pool.clone(), "first")
            .await
            .expect("delete must succeed");

        let remaining = fetch_transcriptions(pool, 10, 0)
            .await
            .expect("rows must be readable");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "second");
    }

    /// The migrated table must carry exactly the columns the writer binds, by
    /// name.
    ///
    /// This compares names rather than a count. A `COUNT(*)` against
    /// `TRANSCRIPTION_COLUMNS.len()` passes for a table that no longer has the
    /// column the writer binds, because a rename leaves the count untouched —
    /// the guard only notices columns being added, never ones being renamed or
    /// dropped. Comparing the name sets fails on either.
    ///
    /// Order is deliberately not asserted: `TRANSCRIPTION_COLUMNS` is the
    /// placeholder-binding order, and migration 069 builds the table in a
    /// different physical order (`sanitized_transcript` ninth here, nineteenth
    /// there). Every statement in this file names its columns explicitly, so
    /// physical order is not something the writer depends on.
    #[tokio::test]
    async fn the_fixture_schema_covers_every_bound_column() {
        let declared: Vec<String> = {
            let pool = transcription_pool("case").await;
            sqlx::query("SELECT name FROM pragma_table_info('transcriptions')")
                .fetch_all(&pool)
                .await
                .expect("pragma must be readable")
                .iter()
                .map(|row| row.get::<String, _>("name"))
                .collect()
        };

        let mut declared_names = declared;
        declared_names.sort();
        let mut expected_names = super::TRANSCRIPTION_COLUMNS.to_vec();
        expected_names.sort();

        assert_eq!(
            declared_names, expected_names,
            "the migrated `transcriptions` table and TRANSCRIPTION_COLUMNS name \
             different columns, so a write binds a column the schema lacks or \
             drops one it has"
        );
    }

    /// Write a row without the retention pass, so a test can model a database
    /// an earlier build left above the limit.
    async fn seed_row(pool: &SqlitePool, row: &Transcription) {
        bind_transcription_fields(
            sqlx::query(&format!(
                "INSERT INTO transcriptions ({}) VALUES ({})",
                transcription_column_list(),
                positional_placeholders(super::TRANSCRIPTION_COLUMNS.len()),
            )),
            row,
        )
        .execute(pool)
        .await
        .expect("seed row");
    }

    async fn stored_ids(pool: &SqlitePool) -> Vec<String> {
        sqlx::query_scalar("SELECT id FROM transcriptions ORDER BY timestamp DESC, id DESC")
            .fetch_all(pool)
            .await
            .expect("read stored ids")
    }

    fn window_size() -> usize {
        usize::try_from(MAX_RETAINED_TRANSCRIPTIONS).expect("window fits a usize")
    }

    #[tokio::test]
    async fn every_insert_keeps_only_the_newest_window_of_rows() {
        let pool = transcription_pool("retention-window").await;
        let mut evicted = Vec::new();
        for index in 0..(window_size() + 5) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000 + index as i64;
            let inserted = insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert");
            evicted.extend(inserted.evicted_ids);
        }

        let stored = stored_ids(&pool).await;
        assert_eq!(stored.len(), window_size());
        assert_eq!(
            evicted,
            vec![
                "row-00".to_string(),
                "row-01".to_string(),
                "row-02".to_string(),
                "row-03".to_string(),
                "row-04".to_string(),
            ],
            "the five oldest rows leave in the order the window pushed them out"
        );
        assert!(!stored.contains(&"row-00".to_string()));
        assert!(stored.contains(&format!("row-{:02}", window_size() + 4)));
    }

    #[tokio::test]
    async fn a_row_without_audio_still_counts_toward_the_window() {
        let pool = transcription_pool("retention-no-audio").await;
        for index in 0..(window_size() + 1) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000 + index as i64;
            assert!(row.audio.is_none());
            insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert");
        }

        let stored = stored_ids(&pool).await;
        assert_eq!(stored.len(), window_size());
        assert!(
            !stored.contains(&"row-00".to_string()),
            "a row with no snapshot is not exempt from the window"
        );
        let queued: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_audio_deletions")
            .fetch_one(&pool)
            .await
            .expect("count queued deletions");
        assert_eq!(queued, 0, "a row with no snapshot queues no file");
    }

    #[tokio::test]
    async fn rows_sharing_a_timestamp_leave_the_window_by_id() {
        let pool = transcription_pool("retention-tie-break").await;
        for index in 0..(window_size() + 1) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000;
            seed_row(&pool, &row).await;
        }

        let evicted = {
            let mut transaction = pool.begin().await.expect("begin");
            let evicted = enforce_transcription_retention(&mut transaction, &[])
                .await
                .expect("enforce");
            transaction.commit().await.expect("commit");
            evicted
        };

        assert_eq!(
            evicted,
            vec!["row-00".to_string()],
            "the id breaks the tie, so the same row cannot move in and out of the window"
        );
        let stored = stored_ids(&pool).await;
        assert_eq!(stored.len(), window_size());
        assert!(stored.contains(&"row-20".to_string()));
    }

    #[tokio::test]
    async fn an_evicted_row_with_audio_is_queued_for_deletion() {
        let pool = transcription_pool("retention-queues-audio").await;
        let mut oldest = transcription("oldest", "one two");
        oldest.timestamp = 1_700_000_000_000;
        oldest.audio = Some(crate::domain::TranscriptionAudioSnapshot {
            file_path: "/audio/oldest.m4a".to_string(),
            duration_ms: 1_000,
        });
        seed_row(&pool, &oldest).await;
        for index in 0..window_size() {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_001 + index as i64;
            seed_row(&pool, &row).await;
        }

        let evicted = {
            let mut transaction = pool.begin().await.expect("begin");
            let evicted = enforce_transcription_retention(&mut transaction, &[])
                .await
                .expect("enforce");
            transaction.commit().await.expect("commit");
            evicted
        };

        assert_eq!(evicted, vec!["oldest".to_string()]);
        let queued: Vec<String> = sqlx::query_scalar("SELECT id FROM pending_audio_deletions")
            .fetch_all(&pool)
            .await
            .expect("read queue");
        assert_eq!(
            queued,
            vec!["oldest".to_string()],
            "the file is queued in the same transaction that removed the row"
        );
    }

    #[tokio::test]
    async fn a_database_from_an_earlier_build_is_trimmed_without_a_new_insert() {
        let pool = transcription_pool("retention-upgrade").await;
        for index in 0..(window_size() + 5) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000 + index as i64;
            seed_row(&pool, &row).await;
        }

        let evicted = {
            let mut transaction = pool.begin().await.expect("begin");
            let evicted = enforce_transcription_retention(&mut transaction, &[])
                .await
                .expect("enforce");
            transaction.commit().await.expect("commit");
            evicted
        };

        assert_eq!(evicted.len(), 5, "the five rows past the window are gone");
        let stored = stored_ids(&pool).await;
        assert_eq!(stored.len(), window_size());
        assert!(stored.contains(&format!("row-{:02}", window_size() + 4)));
    }

    #[tokio::test]
    async fn a_protected_row_outside_the_window_survives_the_pass() {
        let pool = transcription_pool("retention-protected").await;
        for index in 0..(window_size() + 5) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000 + index as i64;
            seed_row(&pool, &row).await;
        }

        let protected = vec!["row-00".to_string(), "row-01".to_string()];
        let evicted = {
            let mut transaction = pool.begin().await.expect("begin");
            let evicted = enforce_transcription_retention(&mut transaction, &protected)
                .await
                .expect("enforce");
            transaction.commit().await.expect("commit");
            evicted
        };

        assert_eq!(
            evicted,
            vec![
                "row-02".to_string(),
                "row-03".to_string(),
                "row-04".to_string(),
                "row-05".to_string(),
                "row-06".to_string()
            ],
            "the pass deletes the oldest rows it may delete until the count is back"
        );
        let stored = stored_ids(&pool).await;
        assert_eq!(
            stored.len(),
            window_size(),
            "skipping the protected rows still brings the table back to the limit"
        );
        assert!(
            stored.contains(&"row-00".to_string()) && stored.contains(&"row-01".to_string()),
            "a pending manual delete stays undoable until its timer fires"
        );
    }

    #[tokio::test]
    async fn the_inserted_row_survives_even_with_an_older_timestamp() {
        let pool = transcription_pool("retention-insert-protected").await;
        for index in 0..window_size() {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = 1_700_000_000_000 + index as i64;
            seed_row(&pool, &row).await;
        }

        let mut backdated = transcription("backdated", "one two");
        backdated.timestamp = 1_600_000_000_000;
        let inserted = insert_transcription(pool.clone(), &backdated, &["backdated".to_string()])
            .await
            .expect("insert");

        assert_eq!(inserted.evicted_ids, vec!["row-00".to_string()]);
        let stored = stored_ids(&pool).await;
        assert_eq!(stored.len(), window_size());
        assert!(
            stored.contains(&"backdated".to_string()),
            "the row the caller just saved is never the row retention deletes"
        );
    }

    #[tokio::test]
    async fn retention_keeps_the_usage_the_evicted_rows_recorded() {
        let pool = transcription_pool("retention-usage").await;
        let first_timestamp = 1_700_000_000_000;
        let local_date = chrono::Local
            .timestamp_millis_opt(first_timestamp)
            .single()
            .expect("valid local timestamp")
            .format("%Y-%m-%d")
            .to_string();
        upsert_user(pool.clone(), &user(&local_date[..7]))
            .await
            .expect("seed profile");

        for index in 0..(window_size() + 1) {
            let mut row = transcription(&format!("row-{index:02}"), "one two");
            row.timestamp = first_timestamp + index as i64;
            insert_transcription(pool.clone(), &row, &[])
                .await
                .expect("insert");
        }

        assert_eq!(stored_ids(&pool).await.len(), window_size());
        let words = i64::try_from((window_size() + 1) * 2).expect("word count fits");
        let activity = fetch_daily_activity(pool.clone(), &local_date, &local_date)
            .await
            .expect("read daily activity");
        assert_eq!(
            activity.first().map(|row| row.word_count),
            Some(words),
            "deleting a row does not undo the usage it recorded"
        );
        let profile = fetch_user(pool)
            .await
            .expect("read profile")
            .expect("profile exists");
        assert_eq!(profile.words_total, words);
        assert_eq!(profile.words_this_month, words);
    }
}
