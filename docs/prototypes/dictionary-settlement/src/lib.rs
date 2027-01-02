//! Isolated SQLite experiment. Not a production implementation, migration,
//! Tauri command, encrypted recovery store or safe-to-ship ledger.
//!
//! It intentionally stores plaintext test payloads so that byte-for-byte
//! identity is explicit. Production must not copy this schema without a
//! privacy, canonicalization, clear-data and retention design.

use sqlx::{Row, Sqlite, SqlitePool, Transaction};

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Committed,
    Sealed,
}

#[derive(Debug)]
pub enum ExperimentError {
    Database(sqlx::Error),
    MismatchedPayload,
    InvalidReceipt,
}

impl From<sqlx::Error> for ExperimentError {
    fn from(value: sqlx::Error) -> Self {
        Self::Database(value)
    }
}

type Result<T> = std::result::Result<T, ExperimentError>;

/// Deliberately separate from real application tables and migrations.
pub async fn install_fixture(pool: &SqlitePool) -> Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS experiment_terms (id TEXT PRIMARY KEY, value TEXT NOT NULL);\
         CREATE TABLE IF NOT EXISTS experiment_operations (\
         operation_id TEXT PRIMARY KEY, payload TEXT NOT NULL,\
         state TEXT NOT NULL CHECK (state IN ('committed', 'sealed')));",
    )
    .execute(pool)
    .await?;
    Ok(())
}

fn payload(terms: &[(String, String)]) -> String {
    // This is deterministic only for this narrow Rust fixture. It is NOT a
    // specified cross-language, versioned canonical encoding.
    serde_json::to_string(terms).expect("string pairs serialize")
}

async fn existing(
    transaction: &mut Transaction<'_, Sqlite>,
    operation_id: &str,
    body: &str,
) -> Result<Option<Outcome>> {
    let row =
        sqlx::query("SELECT payload, state FROM experiment_operations WHERE operation_id = ?1")
            .bind(operation_id)
            .fetch_optional(&mut **transaction)
            .await?;
    let Some(row) = row else { return Ok(None) };
    if row.get::<String, _>("payload") != body {
        return Err(ExperimentError::MismatchedPayload);
    }
    match row.get::<String, _>("state").as_str() {
        "committed" => Ok(Some(Outcome::Committed)),
        "sealed" => Ok(Some(Outcome::Sealed)),
        _ => Err(ExperimentError::InvalidReceipt),
    }
}

async fn insert_terms_and_receipt(
    tx: &mut Transaction<'_, Sqlite>,
    operation_id: &str,
    terms: &[(String, String)],
    body: &str,
) -> Result<()> {
    for (id, value) in terms {
        sqlx::query("INSERT INTO experiment_terms (id, value) VALUES (?1, ?2)")
            .bind(id)
            .bind(value)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query("INSERT INTO experiment_operations (operation_id, payload, state) VALUES (?1, ?2, 'committed')")
        .bind(operation_id)
        .bind(body)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Replay is idempotent only within this experiment's ledger lifetime.
pub async fn write(
    pool: &SqlitePool,
    operation_id: &str,
    terms: &[(String, String)],
) -> Result<Outcome> {
    let body = payload(terms);
    // Acquire SQLite's writer reservation before checking the receipt, so two
    // independent connections cannot both observe absence and then decide.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if let Some(outcome) = existing(&mut tx, operation_id, &body).await? {
        tx.commit().await?;
        return Ok(outcome);
    }
    insert_terms_and_receipt(&mut tx, operation_id, terms, &body).await?;
    tx.commit().await?;
    Ok(Outcome::Committed)
}

/// Seal absence under the same writer reservation used by `write`.
pub async fn settle(
    pool: &SqlitePool,
    operation_id: &str,
    terms: &[(String, String)],
) -> Result<Outcome> {
    let body = payload(terms);
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if let Some(outcome) = existing(&mut tx, operation_id, &body).await? {
        tx.commit().await?;
        return Ok(outcome);
    }
    sqlx::query("INSERT INTO experiment_operations (operation_id, payload, state) VALUES (?1, ?2, 'sealed')")
        .bind(operation_id)
        .bind(body)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Outcome::Sealed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
    use std::{path::PathBuf, time::Duration};
    use tokio::time::timeout;

    struct Fixture {
        dir: PathBuf,
        options: SqliteConnectOptions,
        pool: SqlitePool,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    async fn fixture() -> Fixture {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "maus-settle-model-{}-{stamp}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&dir).unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.join("model.db"))
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options.clone())
            .await
            .unwrap();
        install_fixture(&pool).await.unwrap();
        Fixture { dir, options, pool }
    }

    fn terms() -> Vec<(String, String)> {
        vec![
            ("id-1".into(), "first".into()),
            ("id-2".into(), "second".into()),
        ]
    }

    async fn count(pool: &SqlitePool, table: &str) -> i64 {
        // Table is a fixed test-only literal, never an untrusted identifier.
        assert!(matches!(
            table,
            "experiment_terms" | "experiment_operations"
        ));
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn commit_then_lost_response_and_replay_do_not_duplicate() {
        let f = fixture().await;
        let t = terms();
        // Discard the returned result to model a lost response after commit.
        let _ = write(&f.pool, "op", &t).await.unwrap();
        assert_eq!(settle(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        assert_eq!(write(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
        assert_eq!(count(&f.pool, "experiment_operations").await, 1);
    }

    #[tokio::test]
    async fn sealed_absence_rejects_a_late_write_after_reopening() {
        let f = fixture().await;
        let t = terms();
        assert_eq!(settle(&f.pool, "op", &t).await.unwrap(), Outcome::Sealed);
        f.pool.close().await;
        let reopened = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(f.options.clone())
            .await
            .unwrap();
        assert_eq!(write(&reopened, "op", &t).await.unwrap(), Outcome::Sealed);
        assert_eq!(settle(&reopened, "op", &t).await.unwrap(), Outcome::Sealed);
        assert_eq!(count(&reopened, "experiment_terms").await, 0);
        reopened.close().await;
    }

    #[tokio::test]
    async fn identity_mismatch_fails_closed_for_both_terminal_states() {
        let f = fixture().await;
        let t = terms();
        let mut changed = t.clone();
        changed[0].1 = "different".into();
        assert_eq!(
            write(&f.pool, "committed", &t).await.unwrap(),
            Outcome::Committed
        );
        assert!(matches!(
            write(&f.pool, "committed", &changed).await,
            Err(ExperimentError::MismatchedPayload)
        ));
        assert!(matches!(
            settle(&f.pool, "committed", &changed).await,
            Err(ExperimentError::MismatchedPayload)
        ));
        assert_eq!(
            settle(&f.pool, "sealed", &t).await.unwrap(),
            Outcome::Sealed
        );
        assert!(matches!(
            write(&f.pool, "sealed", &changed).await,
            Err(ExperimentError::MismatchedPayload)
        ));
        assert!(matches!(
            settle(&f.pool, "sealed", &changed).await,
            Err(ExperimentError::MismatchedPayload)
        ));
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
    }

    #[tokio::test]
    async fn a_failed_batch_leaves_neither_partial_terms_nor_a_commit_receipt() {
        let f = fixture().await;
        sqlx::query("CREATE TRIGGER fail_second BEFORE INSERT ON experiment_terms WHEN NEW.id = 'id-2' BEGIN SELECT RAISE(ABORT, 'injected'); END")
            .execute(&f.pool).await.unwrap();
        assert!(matches!(
            write(&f.pool, "op", &terms()).await,
            Err(ExperimentError::Database(_))
        ));
        assert_eq!(count(&f.pool, "experiment_terms").await, 0);
        assert_eq!(count(&f.pool, "experiment_operations").await, 0);
        assert_eq!(
            settle(&f.pool, "op", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        assert_eq!(
            write(&f.pool, "op", &terms()).await.unwrap(),
            Outcome::Sealed
        );
    }

    #[tokio::test]
    async fn settling_waits_for_writer_then_reports_its_committed_receipt() {
        let f = fixture().await;
        let t = terms();
        let mut tx = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        insert_terms_and_receipt(&mut tx, "op", &t, &payload(&t))
            .await
            .unwrap();
        let pool = f.pool.clone();
        let other_terms = t.clone();
        let (started, wait_started) = tokio::sync::oneshot::channel();
        let mut settling = tokio::spawn(async move {
            started.send(()).unwrap();
            settle(&pool, "op", &other_terms).await
        });
        wait_started.await.unwrap();
        assert!(timeout(Duration::from_millis(100), &mut settling)
            .await
            .is_err());
        tx.commit().await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(3), settling)
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
            Outcome::Committed
        );
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
    }

    #[tokio::test]
    async fn aborted_inflight_writer_allows_a_seal_that_blocks_late_replay() {
        let f = fixture().await;
        let t = terms();
        let mut tx = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        insert_terms_and_receipt(&mut tx, "op", &t, &payload(&t))
            .await
            .unwrap();
        let pool = f.pool.clone();
        let other_terms = t.clone();
        let (started, wait_started) = tokio::sync::oneshot::channel();
        let mut settling = tokio::spawn(async move {
            started.send(()).unwrap();
            settle(&pool, "op", &other_terms).await
        });
        wait_started.await.unwrap();
        assert!(timeout(Duration::from_millis(100), &mut settling)
            .await
            .is_err());
        tx.rollback().await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(3), settling)
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
            Outcome::Sealed
        );
        assert_eq!(write(&f.pool, "op", &t).await.unwrap(), Outcome::Sealed);
        assert_eq!(count(&f.pool, "experiment_terms").await, 0);
    }

    #[tokio::test]
    async fn later_deletions_do_not_change_the_historical_receipt_or_recreate_terms() {
        let f = fixture().await;
        let t = terms();
        assert_eq!(write(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        sqlx::query("DELETE FROM experiment_terms WHERE id = 'id-1'")
            .execute(&f.pool)
            .await
            .unwrap();
        assert_eq!(settle(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        assert_eq!(write(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        assert_eq!(count(&f.pool, "experiment_terms").await, 1);
    }

    fn kill_child_at_marker(dir: &std::path::Path, child_test: &str, marker: &str) {
        use std::io::{BufRead, BufReader};
        use std::process::Stdio;
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", child_test, "--ignored", "--nocapture"])
            .env("SETTLEMENT_EXPERIMENT_DATABASE", dir.join("model.db"))
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, received) = std::sync::mpsc::channel();
        let marker = marker.to_owned();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if line.contains(&marker) {
                    let _ = sender.send(());
                    break;
                }
            }
        });
        let ready = received.recv_timeout(Duration::from_secs(10)).is_ok();
        // Always reap the child, including on a failed or timed-out setup.
        let kill = child.kill();
        let status = child.wait().unwrap();
        reader.join().unwrap();
        assert!(ready, "child did not reach the requested marker");
        kill.unwrap();
        assert!(!status.success());
    }

    #[tokio::test]
    async fn killed_writer_leaves_no_partial_batch_or_committed_receipt() {
        let f = fixture().await;
        f.pool.close().await;
        kill_child_at_marker(
            &f.dir,
            "tests::child_holds_uncommitted_write",
            "EXPERIMENT_UNCOMMITTED_READY",
        );
        let reopened = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(f.options.clone())
            .await
            .unwrap();
        assert_eq!(count(&reopened, "experiment_terms").await, 0);
        assert_eq!(count(&reopened, "experiment_operations").await, 0);
        assert_eq!(
            settle(&reopened, "op", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        assert_eq!(
            write(&reopened, "op", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        reopened.close().await;
    }

    // The parent kills this process after the insert, before COMMIT.
    #[tokio::test]
    #[ignore]
    async fn child_holds_uncommitted_write() {
        use std::io::Write;
        let path = std::env::var_os("SETTLEMENT_EXPERIMENT_DATABASE")
            .expect("parent must provide test database");
        let options = SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let t = terms();
        insert_terms_and_receipt(&mut tx, "op", &t, &payload(&t))
            .await
            .unwrap();
        println!("EXPERIMENT_UNCOMMITTED_READY");
        std::io::stdout().flush().unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
        tx.commit().await.unwrap();
    }

    #[tokio::test]
    async fn killed_after_commit_recovers_receipt_without_duplicating_terms() {
        let f = fixture().await;
        f.pool.close().await;
        kill_child_at_marker(
            &f.dir,
            "tests::child_holds_committed_write",
            "EXPERIMENT_COMMITTED_READY",
        );
        let reopened = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(f.options.clone())
            .await
            .unwrap();
        assert_eq!(
            settle(&reopened, "op", &terms()).await.unwrap(),
            Outcome::Committed
        );
        assert_eq!(
            write(&reopened, "op", &terms()).await.unwrap(),
            Outcome::Committed
        );
        assert_eq!(count(&reopened, "experiment_terms").await, 2);
        assert_eq!(count(&reopened, "experiment_operations").await, 1);
        reopened.close().await;
    }

    // The parent kills this process after COMMIT, before returning to a caller.
    #[tokio::test]
    #[ignore]
    async fn child_holds_committed_write() {
        use std::io::Write;
        let path = std::env::var_os("SETTLEMENT_EXPERIMENT_DATABASE")
            .expect("parent must provide test database");
        let options = SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        assert_eq!(
            write(&pool, "op", &terms()).await.unwrap(),
            Outcome::Committed
        );
        println!("EXPERIMENT_COMMITTED_READY");
        std::io::stdout().flush().unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
    }

    #[tokio::test]
    async fn a_seal_survives_a_separate_process_opening_the_database() {
        let f = fixture().await;
        assert_eq!(
            settle(&f.pool, "op", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        f.pool.close().await;
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::child_rejects_late_write",
                "--ignored",
                "--nocapture",
            ])
            .env("SETTLEMENT_EXPERIMENT_DATABASE", f.dir.join("model.db"))
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let exited = loop {
            if child.try_wait().unwrap().is_some() {
                break true;
            }
            if std::time::Instant::now() >= deadline {
                child.kill().unwrap();
                break false;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        let child = child.wait_with_output().unwrap();
        assert!(exited, "child timed out");
        assert!(
            child.status.success(),
            "child failed: {}",
            String::from_utf8_lossy(&child.stderr)
        );
        let out = String::from_utf8_lossy(&child.stdout);
        assert!(
            out.contains("running 1 test") && out.contains("test result: ok"),
            "child did not run: {out}"
        );
        let reopened = SqlitePoolOptions::new()
            .connect_with(f.options.clone())
            .await
            .unwrap();
        assert_eq!(count(&reopened, "experiment_terms").await, 0);
        reopened.close().await;
    }

    // Invoked only by the preceding test, with an isolated temporary database.
    #[tokio::test]
    #[ignore]
    async fn child_rejects_late_write() {
        let path = std::env::var_os("SETTLEMENT_EXPERIMENT_DATABASE")
            .expect("parent must provide test database");
        let options = SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        assert_eq!(write(&pool, "op", &terms()).await.unwrap(), Outcome::Sealed);
        pool.close().await;
    }

    #[tokio::test]
    async fn a_seal_holding_the_writer_reservation_prevents_a_late_commit() {
        let f = fixture().await;
        let t = terms();
        let mut tx = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query("INSERT INTO experiment_operations (operation_id, payload, state) VALUES (?1, ?2, 'sealed')")
            .bind("op").bind(payload(&t)).execute(&mut *tx).await.unwrap();
        let pool = f.pool.clone();
        let later = t.clone();
        let (started, wait_started) = tokio::sync::oneshot::channel();
        let mut writing = tokio::spawn(async move {
            started.send(()).unwrap();
            write(&pool, "op", &later).await
        });
        wait_started.await.unwrap();
        assert!(timeout(Duration::from_millis(100), &mut writing)
            .await
            .is_err());
        tx.commit().await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(3), writing)
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
            Outcome::Sealed
        );
        assert_eq!(count(&f.pool, "experiment_terms").await, 0);
    }

    #[tokio::test]
    async fn an_id_conflict_cannot_leave_another_operations_partial_batch_or_receipt() {
        let f = fixture().await;
        assert_eq!(
            write(&f.pool, "first", &[("id-2".into(), "existing".into())])
                .await
                .unwrap(),
            Outcome::Committed
        );
        assert!(matches!(
            write(&f.pool, "second", &terms()).await,
            Err(ExperimentError::Database(_))
        ));
        assert_eq!(count(&f.pool, "experiment_terms").await, 1);
        assert_eq!(count(&f.pool, "experiment_operations").await, 1);
        assert_eq!(
            settle(&f.pool, "second", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        assert_eq!(
            write(&f.pool, "second", &terms()).await.unwrap(),
            Outcome::Sealed
        );
    }

    #[tokio::test]
    async fn failed_settle_does_not_mean_the_write_was_sealed() {
        let f = fixture().await;
        let writer = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let short_wait = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(f.options.clone().busy_timeout(Duration::from_millis(25)))
            .await
            .unwrap();
        assert!(matches!(
            settle(&short_wait, "op", &terms()).await,
            Err(ExperimentError::Database(_))
        ));
        writer.rollback().await.unwrap();
        assert_eq!(
            write(&f.pool, "op", &terms()).await.unwrap(),
            Outcome::Committed
        );
        short_wait.close().await;
    }

    #[tokio::test]
    async fn a_rolled_back_seal_is_not_a_terminal_outcome() {
        let f = fixture().await;
        let t = terms();
        let mut tx = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query("INSERT INTO experiment_operations (operation_id, payload, state) VALUES (?1, ?2, 'sealed')")
            .bind("op").bind(payload(&t)).execute(&mut *tx).await.unwrap();
        tx.rollback().await.unwrap();
        assert_eq!(write(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
        assert_eq!(settle(&f.pool, "op", &t).await.unwrap(), Outcome::Committed);
    }

    #[tokio::test]
    async fn concurrent_write_and_settle_agree_on_one_terminal_state() {
        let f = fixture().await;
        for index in 0..32 {
            let operation = format!("op-{index}");
            let rows = vec![
                (format!("{index}-a"), "alpha".into()),
                (format!("{index}-b"), "beta".into()),
            ];
            let (written, settled) = if index % 2 == 0 {
                tokio::join!(
                    write(&f.pool, &operation, &rows),
                    settle(&f.pool, &operation, &rows)
                )
            } else {
                let (settled, written) = tokio::join!(
                    settle(&f.pool, &operation, &rows),
                    write(&f.pool, &operation, &rows)
                );
                (written, settled)
            };
            let written = written.unwrap();
            assert_eq!(written, settled.unwrap());
            let present: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM experiment_terms WHERE id IN (?1, ?2)")
                    .bind(&rows[0].0)
                    .bind(&rows[1].0)
                    .fetch_one(&f.pool)
                    .await
                    .unwrap();
            assert_eq!(present, if written == Outcome::Committed { 2 } else { 0 });
            assert_eq!(settle(&f.pool, &operation, &rows).await.unwrap(), written);
        }
        assert_eq!(count(&f.pool, "experiment_operations").await, 32);
    }

    #[tokio::test]
    async fn simultaneous_identical_writes_leave_one_batch_and_receipt() {
        let f = fixture().await;
        let a = f.pool.clone();
        let b = f.pool.clone();
        let first = terms();
        let second = first.clone();
        let (one, two) = tokio::join!(write(&a, "op", &first), write(&b, "op", &second));
        assert_eq!(one.unwrap(), Outcome::Committed);
        assert_eq!(two.unwrap(), Outcome::Committed);
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
        assert_eq!(count(&f.pool, "experiment_operations").await, 1);
    }

    #[tokio::test]
    async fn deleting_receipts_allows_a_previously_sealed_write_to_commit() {
        let f = fixture().await;
        let rows = terms();
        assert_eq!(
            settle(&f.pool, "old-op", &rows).await.unwrap(),
            Outcome::Sealed
        );
        // Model an unsafe clear that deletes both terms and the seal ledger.
        let mut tx = f.pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        sqlx::query("DELETE FROM experiment_terms")
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("DELETE FROM experiment_operations")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        // This is a counterexample, NOT a desired product behavior: a delayed
        // request now has no tombstone and inserts data after the clear.
        assert_eq!(
            write(&f.pool, "old-op", &rows).await.unwrap(),
            Outcome::Committed
        );
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
    }

    async fn install_epoch(pool: &SqlitePool) {
        sqlx::query("CREATE TABLE experiment_epoch (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), generation INTEGER NOT NULL)")
            .execute(pool).await.unwrap();
        sqlx::query("INSERT INTO experiment_epoch VALUES (1, 0)")
            .execute(pool)
            .await
            .unwrap();
    }

    // Only a model of a stable, single SQLite file: it does not model database
    // replacement, encrypted keys, cross-process lifecycle or identity issuance.
    async fn clear_with_epoch(pool: &SqlitePool) -> Result<()> {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("UPDATE experiment_epoch SET generation = generation + 1 WHERE singleton = 1")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM experiment_terms")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM experiment_operations")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    async fn write_with_epoch(
        pool: &SqlitePool,
        generation: i64,
        op: &str,
        rows: &[(String, String)],
    ) -> Result<Option<Outcome>> {
        let body = payload(rows);
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        let current: i64 =
            sqlx::query_scalar("SELECT generation FROM experiment_epoch WHERE singleton = 1")
                .fetch_one(&mut *tx)
                .await?;
        if current != generation {
            tx.rollback().await?;
            return Ok(None);
        }
        if let Some(outcome) = existing(&mut tx, op, &body).await? {
            tx.commit().await?;
            return Ok(Some(outcome));
        }
        insert_terms_and_receipt(&mut tx, op, rows, &body).await?;
        tx.commit().await?;
        Ok(Some(Outcome::Committed))
    }

    #[tokio::test]
    async fn model_epoch_serializes_clear_against_old_writes() {
        let f = fixture().await;
        install_epoch(&f.pool).await;
        for generation in 0..32 {
            let op = format!("old-{generation}");
            let rows = vec![(format!("row-{generation}"), "synthetic".into())];
            let (write_result, clear_result) = if generation % 2 == 0 {
                tokio::join!(
                    write_with_epoch(&f.pool, generation, &op, &rows),
                    clear_with_epoch(&f.pool)
                )
            } else {
                let (clear_result, write_result) = tokio::join!(
                    clear_with_epoch(&f.pool),
                    write_with_epoch(&f.pool, generation, &op, &rows)
                );
                (write_result, clear_result)
            };
            clear_result.unwrap();
            assert!(matches!(
                write_result.unwrap(),
                Some(Outcome::Committed) | None
            ));
            assert_eq!(count(&f.pool, "experiment_terms").await, 0);
            assert_eq!(
                write_with_epoch(&f.pool, generation, &op, &rows)
                    .await
                    .unwrap(),
                None
            );
            assert_eq!(count(&f.pool, "experiment_operations").await, 0);
        }
        assert_eq!(
            write_with_epoch(&f.pool, 32, "new", &terms())
                .await
                .unwrap(),
            Some(Outcome::Committed)
        );
    }

    #[tokio::test]
    async fn resetting_the_epoch_reaccepts_a_delayed_old_request() {
        let f = fixture().await;
        install_epoch(&f.pool).await;
        clear_with_epoch(&f.pool).await.unwrap();
        assert_eq!(
            write_with_epoch(&f.pool, 0, "old", &terms()).await.unwrap(),
            None
        );
        // Simulate identity metadata being recreated with an old initial value.
        sqlx::query("UPDATE experiment_epoch SET generation = 0 WHERE singleton = 1")
            .execute(&f.pool)
            .await
            .unwrap();
        assert_eq!(
            write_with_epoch(&f.pool, 0, "old", &terms()).await.unwrap(),
            Some(Outcome::Committed)
        );
        assert_eq!(count(&f.pool, "experiment_terms").await, 2);
    }

    #[tokio::test]
    async fn model_epoch_covers_both_orderings_and_a_clean_reopen() {
        let f = fixture().await;
        install_epoch(&f.pool).await;
        let rows = terms();
        // Writer wins: clear removes the committed rows and receipt.
        assert_eq!(
            write_with_epoch(&f.pool, 0, "before", &rows).await.unwrap(),
            Some(Outcome::Committed)
        );
        clear_with_epoch(&f.pool).await.unwrap();
        assert_eq!(count(&f.pool, "experiment_terms").await, 0);
        // Clear wins: the old generation is rejected before any insertion.
        assert_eq!(
            write_with_epoch(&f.pool, 0, "after", &rows).await.unwrap(),
            None
        );
        f.pool.close().await;
        let reopened = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(f.options.clone())
            .await
            .unwrap();
        assert_eq!(
            write_with_epoch(&reopened, 0, "after-reopen", &rows)
                .await
                .unwrap(),
            None
        );
        assert_eq!(count(&reopened, "experiment_terms").await, 0);
        assert_eq!(
            write_with_epoch(&reopened, 1, "fresh", &rows)
                .await
                .unwrap(),
            Some(Outcome::Committed)
        );
        reopened.close().await;
    }

    #[tokio::test]
    async fn unguarded_settle_can_recreate_a_tombstone_after_clear() {
        let f = fixture().await;
        install_epoch(&f.pool).await;
        clear_with_epoch(&f.pool).await.unwrap();
        // The original settle function has no epoch argument: this deliberately
        // demonstrates a remaining hole, not a supported clear protocol.
        assert_eq!(
            settle(&f.pool, "old", &terms()).await.unwrap(),
            Outcome::Sealed
        );
        assert_eq!(count(&f.pool, "experiment_operations").await, 1);
        assert_eq!(
            write_with_epoch(&f.pool, 1, "old", &terms()).await.unwrap(),
            Some(Outcome::Sealed)
        );
        assert_eq!(count(&f.pool, "experiment_terms").await, 0);
    }
}
