#![allow(dead_code)]
include!(concat!(env!("OUT_DIR"), "/retention.rs"));

#[cfg(test)]
mod reservation_v2;

#[cfg(test)]
mod tests {
    use super::enforce_transcription_retention;
    use sqlx::{sqlite::SqlitePoolOptions, Row, SqlitePool};

    pub(super) async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE transcriptions (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, audio_path TEXT, recovery_pending INTEGER)")
            .execute(&pool).await.unwrap();
        sqlx::query("CREATE TABLE pending_audio_deletions (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0)")
            .execute(&pool).await.unwrap();
        pool
    }

    pub(super) async fn insert(pool: &SqlitePool, id: &str, timestamp: i64, audio: Option<&str>) {
        sqlx::query("INSERT INTO transcriptions (id, timestamp, audio_path) VALUES (?1, ?2, ?3)")
            .bind(id)
            .bind(timestamp)
            .bind(audio)
            .execute(pool)
            .await
            .unwrap();
    }

    pub(super) async fn ids(pool: &SqlitePool, table: &str) -> Vec<String> {
        sqlx::query(&format!("SELECT id FROM {table} ORDER BY id"))
            .fetch_all(pool)
            .await
            .unwrap()
            .iter()
            .map(|r| r.get("id"))
            .collect()
    }

    pub(super) async fn seed(pool: &SqlitePool, count: i64) {
        for n in 0..count {
            insert(pool, &format!("r{n:02}"), n, Some("managed.wav")).await;
        }
    }

    #[tokio::test]
    async fn oldest_rows_leave_and_audio_is_queued_in_same_commit() {
        let pool = pool().await;
        seed(&pool, 23).await;
        let mut tx = pool.begin().await.unwrap();
        let evicted = enforce_transcription_retention(&mut tx, &[]).await.unwrap();
        assert_eq!(evicted, ["r00", "r01", "r02"]);
        tx.commit().await.unwrap();
        assert_eq!(ids(&pool, "transcriptions").await.len(), 20);
        assert_eq!(ids(&pool, "pending_audio_deletions").await, evicted);
    }

    #[tokio::test]
    async fn caller_rollback_restores_both_rows_and_queue() {
        let pool = pool().await;
        seed(&pool, 21).await;
        let mut tx = pool.begin().await.unwrap();
        assert_eq!(
            enforce_transcription_retention(&mut tx, &[]).await.unwrap(),
            ["r00"]
        );
        tx.rollback().await.unwrap();
        assert_eq!(ids(&pool, "transcriptions").await.len(), 21);
        assert!(ids(&pool, "pending_audio_deletions").await.is_empty());
    }

    #[tokio::test]
    async fn queue_insert_failure_rolls_back_transaction_when_caller_rolls_back() {
        let pool = pool().await;
        seed(&pool, 22).await;
        sqlx::query("CREATE TRIGGER reject_second BEFORE INSERT ON pending_audio_deletions WHEN NEW.id = 'r01' BEGIN SELECT RAISE(ABORT, 'queue failed'); END")
            .execute(&pool).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        assert!(enforce_transcription_retention(&mut tx, &[]).await.is_err());
        tx.rollback().await.unwrap();
        assert_eq!(ids(&pool, "transcriptions").await.len(), 22);
        assert!(ids(&pool, "pending_audio_deletions").await.is_empty());
    }

    #[tokio::test]
    async fn protected_rows_are_skipped_and_ties_use_id_order() {
        let pool = pool().await;
        for n in 0..22 {
            insert(&pool, &format!("r{n:02}"), 1, None).await;
        }
        let mut tx = pool.begin().await.unwrap();
        assert_eq!(
            enforce_transcription_retention(&mut tx, &["r00".into(), "r00".into(), "".into()])
                .await
                .unwrap(),
            ["r01", "r02"]
        );
        tx.commit().await.unwrap();
        assert!(ids(&pool, "transcriptions")
            .await
            .contains(&"r00".to_string()));
        assert!(ids(&pool, "pending_audio_deletions").await.is_empty());
    }

    #[tokio::test]
    async fn existing_queue_attempts_remain_unchanged() {
        let pool = pool().await;
        seed(&pool, 21).await;
        sqlx::query("INSERT INTO pending_audio_deletions VALUES ('r00', 7)")
            .execute(&pool)
            .await
            .unwrap();
        let mut tx = pool.begin().await.unwrap();
        enforce_transcription_retention(&mut tx, &[]).await.unwrap();
        tx.commit().await.unwrap();
        let attempts: i64 =
            sqlx::query_scalar("SELECT attempts FROM pending_audio_deletions WHERE id='r00'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(attempts, 7);
    }

    #[tokio::test]
    async fn a_protection_captured_before_scheduling_does_not_reach_native_pass() {
        let pool = pool().await;
        seed(&pool, 21).await;
        // Model the argument captured before the renderer schedules a delete.
        // The later renderer state is not visible to this native function.
        let captured: Vec<String> = Vec::new();
        let scheduled_after_capture = "r00";
        let mut tx = pool.begin().await.unwrap();
        let evicted = enforce_transcription_retention(&mut tx, &captured)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(evicted.contains(&scheduled_after_capture.to_string()));
        assert!(!ids(&pool, "transcriptions")
            .await
            .contains(&scheduled_after_capture.to_string()));
    }

    // Design sketch only: a native-owned reservation checked in the same
    // SQLite write transaction as retention. Production has no such table or
    // commands. This models the two serial orders, not IPC or crash recovery.
    async fn install_reservations(pool: &SqlitePool) {
        sqlx::query("CREATE TABLE undo_reservations (id TEXT PRIMARY KEY)")
            .execute(pool)
            .await
            .unwrap();
    }

    async fn model_reserve(pool: &SqlitePool, id: &str) -> bool {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let inserted = sqlx::query("INSERT OR IGNORE INTO undo_reservations (id) SELECT id FROM transcriptions WHERE id = ?1")
            .bind(id).execute(&mut *tx).await.unwrap().rows_affected();
        tx.commit().await.unwrap();
        inserted == 1
    }

    async fn model_retention(pool: &SqlitePool) -> Vec<String> {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let protected: Vec<String> = sqlx::query_scalar("SELECT id FROM undo_reservations")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
        let evicted = enforce_transcription_retention(&mut tx, &protected)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        evicted
    }

    async fn model_undo(pool: &SqlitePool, id: &str) -> bool {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let deleted = sqlx::query("DELETE FROM undo_reservations WHERE id = ?1 AND EXISTS (SELECT 1 FROM transcriptions WHERE id = ?1)")
            .bind(id).execute(&mut *tx).await.unwrap().rows_affected();
        tx.commit().await.unwrap();
        deleted == 1
    }

    #[tokio::test]
    async fn model_reservation_before_retention_protects_the_row() {
        let pool = pool().await;
        seed(&pool, 21).await;
        install_reservations(&pool).await;
        assert!(model_reserve(&pool, "r00").await);
        assert_eq!(model_retention(&pool).await, ["r01"]);
        assert!(model_undo(&pool, "r00").await);
        assert!(ids(&pool, "transcriptions")
            .await
            .contains(&"r00".to_string()));
        assert!(!model_undo(&pool, "r00").await);
    }

    #[tokio::test]
    async fn model_retention_before_reservation_reports_missing_row() {
        let pool = pool().await;
        seed(&pool, 21).await;
        install_reservations(&pool).await;
        assert_eq!(model_retention(&pool).await, ["r00"]);
        assert!(!model_reserve(&pool, "r00").await);
        assert!(!model_undo(&pool, "r00").await);
    }

    #[tokio::test]
    async fn model_duplicate_reservation_is_indistinguishable_from_missing() {
        let pool = pool().await;
        seed(&pool, 21).await;
        install_reservations(&pool).await;
        assert!(model_reserve(&pool, "r00").await);
        // A lost success response followed by a retry also returns false even
        // though the reservation is present: this sketch is not idempotent.
        assert!(!model_reserve(&pool, "r00").await);
        assert!(ids(&pool, "undo_reservations")
            .await
            .contains(&"r00".to_string()));
    }

    #[tokio::test]
    async fn model_abandoned_reservation_keeps_row_protected_without_cleanup() {
        let pool = pool().await;
        seed(&pool, 21).await;
        install_reservations(&pool).await;
        assert!(model_reserve(&pool, "r00").await);
        assert_eq!(model_retention(&pool).await, ["r01"]);
        // Model a crash or lost owner by omitting undo/expiry. Another insert
        // and retention pass still preserves the abandoned reservation.
        insert(&pool, "new", 99, None).await;
        assert_eq!(model_retention(&pool).await, ["r02"]);
        assert!(ids(&pool, "transcriptions")
            .await
            .contains(&"r00".to_string()));
    }

    #[tokio::test]
    async fn model_reservation_remains_after_normal_database_reopen() {
        use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
        let path = std::env::temp_dir().join(format!(
            "retention-reservation-model-{}-reopen.sqlite",
            std::process::id()
        ));
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TABLE transcriptions (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, audio_path TEXT, recovery_pending INTEGER)")
            .execute(&pool).await.unwrap();
        sqlx::query("CREATE TABLE pending_audio_deletions (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0)")
            .execute(&pool).await.unwrap();
        install_reservations(&pool).await;
        seed(&pool, 21).await;
        assert!(model_reserve(&pool, "r00").await);
        pool.close().await;
        let reopened = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        assert_eq!(model_retention(&reopened).await, ["r01"]);
        assert!(ids(&reopened, "undo_reservations")
            .await
            .contains(&"r00".to_string()));
        reopened.close().await;
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn model_competing_sqlite_transactions_choose_one_serial_order() {
        use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
        use std::{sync::Arc, time::Duration};
        use tokio::sync::Barrier;

        for run in 0..20 {
            let path = std::env::temp_dir().join(format!(
                "retention-reservation-model-{}-{run}.sqlite",
                std::process::id()
            ));
            // Never open or overwrite an existing file.
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .unwrap();
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .journal_mode(SqliteJournalMode::Wal)
                .busy_timeout(Duration::from_secs(5));
            let pool = SqlitePoolOptions::new()
                .max_connections(2)
                .connect_with(options)
                .await
                .unwrap();
            sqlx::query("CREATE TABLE transcriptions (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, audio_path TEXT, recovery_pending INTEGER)")
                .execute(&pool).await.unwrap();
            sqlx::query("CREATE TABLE pending_audio_deletions (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0)")
                .execute(&pool).await.unwrap();
            install_reservations(&pool).await;
            seed(&pool, 21).await;
            let barrier = Arc::new(Barrier::new(2));
            let b = barrier.clone();
            let p = pool.clone();
            let reserve = tokio::spawn(async move {
                b.wait().await;
                model_reserve(&p, "r00").await
            });
            let p = pool.clone();
            let retention = tokio::spawn(async move {
                barrier.wait().await;
                model_retention(&p).await
            });
            let reserved = reserve.await.unwrap();
            let evicted = retention.await.unwrap();
            if reserved {
                assert_eq!(evicted, ["r01"]);
                assert!(model_undo(&pool, "r00").await);
            } else {
                assert_eq!(evicted, ["r00"]);
                assert!(!model_undo(&pool, "r00").await);
            }
            pool.close().await;
            std::fs::remove_file(path).unwrap();
        }
    }

    #[tokio::test]
    async fn all_protected_rows_can_leave_window_temporarily_exceeded() {
        let pool = pool().await;
        seed(&pool, 21).await;
        let protected = ids(&pool, "transcriptions").await;
        let mut tx = pool.begin().await.unwrap();
        assert!(enforce_transcription_retention(&mut tx, &protected)
            .await
            .unwrap()
            .is_empty());
        tx.commit().await.unwrap();
        assert_eq!(ids(&pool, "transcriptions").await.len(), 21);
    }
}
