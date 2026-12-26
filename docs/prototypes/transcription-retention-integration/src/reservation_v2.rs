//! A second SQLite protocol model. This is test-only and is not app code.
//! Times, retries, recovery, and transport semantics are deliberately absent.
use super::enforce_transcription_retention;
use sqlx::{Row, SqlitePool};

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Pending,
    Undone,
    Committed,
    Missing,
    Busy,
    StaleEpoch,
    Conflict,
}

async fn setup(pool: &SqlitePool) {
    sqlx::query(
        "CREATE TABLE model_epoch (id INTEGER PRIMARY KEY CHECK (id = 1), value INTEGER NOT NULL)",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO model_epoch VALUES (1, 1)")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("CREATE TABLE model_deletes (op_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, row_id TEXT NOT NULL, status TEXT NOT NULL)")
        .execute(pool).await.unwrap();
    sqlx::query("CREATE UNIQUE INDEX model_one_pending_per_row ON model_deletes (epoch, row_id) WHERE status = 'pending'")
        .execute(pool).await.unwrap();
}

fn status(value: &str) -> Outcome {
    match value {
        "pending" => Outcome::Pending,
        "undone" => Outcome::Undone,
        "committed" => Outcome::Committed,
        "missing" => Outcome::Missing,
        _ => panic!("unexpected model status"),
    }
}

async fn reserve(pool: &SqlitePool, op_id: &str, epoch: i64, row_id: &str) -> Outcome {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let current: i64 = sqlx::query_scalar("SELECT value FROM model_epoch WHERE id = 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    if current != epoch {
        return Outcome::StaleEpoch;
    }
    if let Some(existing) =
        sqlx::query("SELECT epoch, row_id, status FROM model_deletes WHERE op_id = ?1")
            .bind(op_id)
            .fetch_optional(&mut *tx)
            .await
            .unwrap()
    {
        return if existing.get::<i64, _>("epoch") != epoch
            || existing.get::<String, _>("row_id") != row_id
        {
            Outcome::Conflict
        } else {
            status(existing.get::<String, _>("status").as_str())
        };
    }
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM model_deletes WHERE epoch = ?1 AND row_id = ?2 AND status = 'pending'")
        .bind(epoch).bind(row_id).fetch_one(&mut *tx).await.unwrap();
    if pending != 0 {
        return Outcome::Busy;
    }
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions WHERE id = ?1")
        .bind(row_id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let new_status = if exists == 0 { "missing" } else { "pending" };
    sqlx::query("INSERT INTO model_deletes VALUES (?1, ?2, ?3, ?4)")
        .bind(op_id)
        .bind(epoch)
        .bind(row_id)
        .bind(new_status)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    status(new_status)
}

// Complete the pending operation at most once; an undo and a delete compete
// under the same write reservation. This is a simplified synthetic deletion,
// not the production audio deletion queue or its file cleanup.
async fn finish(pool: &SqlitePool, op_id: &str, epoch: i64, undo: bool) -> Outcome {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let current: i64 = sqlx::query_scalar("SELECT value FROM model_epoch WHERE id = 1")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    if current != epoch {
        return Outcome::StaleEpoch;
    }
    let Some(op) =
        sqlx::query("SELECT row_id, status FROM model_deletes WHERE op_id = ?1 AND epoch = ?2")
            .bind(op_id)
            .bind(epoch)
            .fetch_optional(&mut *tx)
            .await
            .unwrap()
    else {
        return Outcome::Missing;
    };
    let previous: String = op.get("status");
    if previous != "pending" {
        return status(&previous);
    }
    let id: String = op.get("row_id");
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcriptions WHERE id = ?1")
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let result = if exists == 0 {
        "missing"
    } else if undo {
        "undone"
    } else {
        "committed"
    };
    if result == "committed" {
        sqlx::query("DELETE FROM transcriptions WHERE id = ?1")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    sqlx::query("UPDATE model_deletes SET status = ?1 WHERE op_id = ?2")
        .bind(result)
        .bind(op_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    status(result)
}

async fn retain(pool: &SqlitePool) -> Vec<String> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let ids: Vec<String> = sqlx::query_scalar("SELECT row_id FROM model_deletes WHERE epoch = (SELECT value FROM model_epoch WHERE id = 1) AND status = 'pending'")
        .fetch_all(&mut *tx).await.unwrap();
    let result = enforce_transcription_retention(&mut tx, &ids)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    result
}

// Models clearing state and bumping a durable generation in ONE transaction.
// It does not implement app clear, backups, native writers, or restore.
async fn bump_epoch_and_clear(pool: &SqlitePool) {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE model_epoch SET value = value + 1 WHERE id = 1")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM model_deletes")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM transcriptions")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn same_operation_replay_is_idempotent_and_mismatched_input_conflicts() {
    let pool = super::tests::pool().await;
    super::tests::seed(&pool, 21).await;
    setup(&pool).await;
    assert_eq!(reserve(&pool, "op-a", 1, "r00").await, Outcome::Pending);
    assert_eq!(reserve(&pool, "op-a", 1, "r00").await, Outcome::Pending);
    assert_eq!(reserve(&pool, "op-a", 1, "r01").await, Outcome::Conflict);
    assert_eq!(reserve(&pool, "op-b", 1, "r00").await, Outcome::Busy);
    assert_eq!(retain(&pool).await, ["r01"]);
    assert_eq!(finish(&pool, "op-a", 1, true).await, Outcome::Undone);
    assert_eq!(finish(&pool, "op-a", 1, true).await, Outcome::Undone);
    assert_eq!(finish(&pool, "op-a", 1, false).await, Outcome::Undone);
    assert_eq!(reserve(&pool, "op-a", 1, "r00").await, Outcome::Undone);
}

#[tokio::test]
async fn committed_delete_is_terminal_and_replayed_undo_cannot_recreate_row() {
    let pool = super::tests::pool().await;
    super::tests::seed(&pool, 21).await;
    setup(&pool).await;
    assert_eq!(reserve(&pool, "op-a", 1, "r00").await, Outcome::Pending);
    assert_eq!(finish(&pool, "op-a", 1, false).await, Outcome::Committed);
    assert_eq!(finish(&pool, "op-a", 1, true).await, Outcome::Committed);
    assert!(!super::tests::ids(&pool, "transcriptions")
        .await
        .contains(&"r00".to_owned()));
}

#[tokio::test]
async fn later_retention_can_evict_an_undone_row_normally() {
    let pool = super::tests::pool().await;
    super::tests::seed(&pool, 21).await;
    setup(&pool).await;
    assert_eq!(reserve(&pool, "op-a", 1, "r00").await, Outcome::Pending);
    assert_eq!(finish(&pool, "op-a", 1, true).await, Outcome::Undone);
    assert_eq!(retain(&pool).await, ["r00"]);
    assert_eq!(finish(&pool, "op-a", 1, true).await, Outcome::Undone);
}

#[tokio::test]
async fn epoch_rejects_delayed_old_operation_after_clear_and_row_recreation() {
    let pool = super::tests::pool().await;
    setup(&pool).await;
    super::tests::insert(&pool, "same-id", 1, None).await;
    assert_eq!(
        reserve(&pool, "old-op", 1, "same-id").await,
        Outcome::Pending
    );
    bump_epoch_and_clear(&pool).await;
    super::tests::insert(&pool, "same-id", 2, None).await;
    assert_eq!(
        reserve(&pool, "old-op", 1, "same-id").await,
        Outcome::StaleEpoch
    );
    assert_eq!(finish(&pool, "old-op", 1, false).await, Outcome::StaleEpoch);
    assert!(super::tests::ids(&pool, "transcriptions")
        .await
        .contains(&"same-id".to_owned()));
}

#[tokio::test]
async fn premature_terminal_gc_allows_an_old_operation_to_restart() {
    let pool = super::tests::pool().await;
    setup(&pool).await;
    super::tests::insert(&pool, "row", 1, None).await;
    assert_eq!(reserve(&pool, "op", 1, "row").await, Outcome::Pending);
    assert_eq!(finish(&pool, "op", 1, true).await, Outcome::Undone);
    // A delayed duplicate cannot be distinguished from a new request after GC.
    sqlx::query("DELETE FROM model_deletes WHERE op_id = 'op'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(reserve(&pool, "op", 1, "row").await, Outcome::Pending);
}

#[tokio::test]
async fn competing_undo_and_commit_report_one_terminal_outcome() {
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
    use std::{sync::Arc, time::Duration};
    use tokio::sync::Barrier;
    for run in 0..20 {
        let path =
            std::env::temp_dir().join(format!("retention-v2-{}-{run}.sqlite", std::process::id()));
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
        setup(&pool).await;
        super::tests::insert(&pool, "row", 1, None).await;
        assert_eq!(reserve(&pool, "op", 1, "row").await, Outcome::Pending);
        let barrier = Arc::new(Barrier::new(2));
        let b = barrier.clone();
        let p = pool.clone();
        let undo = tokio::spawn(async move {
            b.wait().await;
            finish(&p, "op", 1, true).await
        });
        let p = pool.clone();
        let commit = tokio::spawn(async move {
            barrier.wait().await;
            finish(&p, "op", 1, false).await
        });
        let u = undo.await.unwrap();
        let c = commit.await.unwrap();
        assert_eq!(u, c);
        let has_row = super::tests::ids(&pool, "transcriptions")
            .await
            .contains(&"row".to_owned());
        match u {
            Outcome::Undone => assert!(has_row),
            Outcome::Committed => assert!(!has_row),
            other => panic!("unexpected terminal outcome: {other:?}"),
        }
        pool.close().await;
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn comparing_only_operation_id_accepts_a_stale_response_after_epoch_change() {
    // Model a response delayed across clear/replacement: ID reuse is unsafe if
    // UI correlation ignores the generation even when native fenced the write.
    let old_response = ("same-operation-id", 1);
    let current_request = ("same-operation-id", 2);
    assert_eq!(old_response.0, current_request.0);
    assert_ne!(old_response, current_request);
}

#[tokio::test]
async fn missing_result_remains_terminal_if_the_row_id_is_reused() {
    let pool = super::tests::pool().await;
    setup(&pool).await;
    assert_eq!(reserve(&pool, "op", 1, "later").await, Outcome::Missing);
    super::tests::insert(&pool, "later", 1, None).await;
    assert_eq!(reserve(&pool, "op", 1, "later").await, Outcome::Missing);
    assert_eq!(finish(&pool, "op", 1, false).await, Outcome::Missing);
    assert!(super::tests::ids(&pool, "transcriptions")
        .await
        .contains(&"later".to_owned()));
}
