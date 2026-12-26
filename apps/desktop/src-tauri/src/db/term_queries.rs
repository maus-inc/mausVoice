use sqlx::{Row, Sqlite, SqlitePool, Transaction};

use crate::domain::Term;

pub async fn insert_term(pool: SqlitePool, term: &Term) -> Result<Term, sqlx::Error> {
    sqlx::query(
        "INSERT INTO terms (id, created_at, created_by_user_id, source_value, destination_value, is_replacement, is_deleted)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&term.id)
    .bind(term.created_at)
    .bind(&term.created_by_user_id)
    .bind(&term.source_value)
    .bind(&term.destination_value)
    .bind(term.is_replacement as i64)
    .bind(term.is_deleted as i64)
    .execute(&pool)
    .await?;

    Ok(term.clone())
}

/// Insert a batch in one SQLite transaction. A successful commit is atomic,
/// but a lost response still leaves the caller uncertain whether it committed.
pub async fn insert_terms_atomically(
    pool: SqlitePool,
    terms: &[Term],
) -> Result<Vec<Term>, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    for term in terms {
        insert_term_in_transaction(&mut transaction, term).await?;
    }
    transaction.commit().await?;
    Ok(terms.to_vec())
}

// Kept separate so both the batch and its process-termination test use the
// same INSERT, while only the batch owns the transaction's commit boundary.
async fn insert_term_in_transaction(
    transaction: &mut Transaction<'_, Sqlite>,
    term: &Term,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO terms (id, created_at, created_by_user_id, source_value, destination_value, is_replacement, is_deleted)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&term.id)
    .bind(term.created_at)
    .bind(&term.created_by_user_id)
    .bind(&term.source_value)
    .bind(&term.destination_value)
    .bind(term.is_replacement as i64)
    .bind(term.is_deleted as i64)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

pub async fn fetch_terms(pool: SqlitePool) -> Result<Vec<Term>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, created_at, created_by_user_id, source_value, destination_value, is_replacement, is_deleted
         FROM terms
         WHERE is_deleted = 0
         ORDER BY created_at DESC",
    )
    .fetch_all(&pool)
    .await?;

    let terms = rows
        .into_iter()
        .map(|row| Term {
            id: row.get::<String, _>("id"),
            created_at: row.get::<i64, _>("created_at"),
            created_by_user_id: row.get::<String, _>("created_by_user_id"),
            source_value: row.get::<String, _>("source_value"),
            destination_value: row.get::<String, _>("destination_value"),
            is_replacement: row.get::<i64, _>("is_replacement") != 0,
            is_deleted: row.get::<i64, _>("is_deleted") != 0,
        })
        .collect();

    Ok(terms)
}

pub async fn update_term(pool: SqlitePool, term: &Term) -> Result<Term, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE terms
         SET source_value = ?2,
             destination_value = ?3,
             is_replacement = ?4
         WHERE id = ?1 AND is_deleted = 0",
    )
    .bind(&term.id)
    .bind(&term.source_value)
    .bind(&term.destination_value)
    .bind(term.is_replacement as i64)
    .execute(&pool)
    .await?;

    if result.rows_affected() == 0 {
        return Err(sqlx::Error::RowNotFound);
    }
    let mut updated = term.clone();
    updated.is_deleted = false;
    Ok(updated)
}

pub async fn delete_term(pool: SqlitePool, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE terms
         SET is_deleted = 1
         WHERE id = ?1",
    )
    .bind(id)
    .execute(&pool)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect to in-memory database");
        sqlx::query(
            "CREATE TABLE terms (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
             created_by_user_id TEXT NOT NULL, source_value TEXT NOT NULL,
             destination_value TEXT NOT NULL, is_replacement INTEGER NOT NULL,
             is_deleted INTEGER NOT NULL)",
        )
        .execute(&pool)
        .await
        .expect("create terms table");
        pool
    }

    fn term(id: &str) -> Term {
        Term {
            id: id.to_string(),
            created_at: 1,
            created_by_user_id: String::new(),
            source_value: "original".to_string(),
            destination_value: String::new(),
            is_replacement: false,
            is_deleted: false,
        }
    }

    #[tokio::test]
    async fn batch_insert_commits_every_term_and_preserves_input_order() {
        let pool = pool().await;
        let terms = vec![term("one"), term("two"), term("three")];
        let created = insert_terms_atomically(pool.clone(), &terms).await.unwrap();
        assert_eq!(
            created.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["one", "two", "three"]
        );
        let rows = fetch_terms(pool).await.unwrap();
        assert_eq!(rows.len(), 3);
        for expected in &terms {
            assert!(rows
                .iter()
                .any(|row| row.id == expected.id && row.source_value == expected.source_value));
        }
    }

    #[tokio::test]
    async fn batch_insert_rolls_back_all_new_terms_when_any_id_conflicts() {
        let pool = pool().await;
        let mut existing = term("taken");
        existing.source_value = "keep existing".into();
        insert_term(pool.clone(), &existing).await.unwrap();
        let terms = vec![term("first"), term("taken"), term("last")];
        assert!(insert_terms_atomically(pool.clone(), &terms).await.is_err());
        let rows = fetch_terms(pool).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "taken");
        assert_eq!(rows[0].source_value, "keep existing");
    }

    #[tokio::test]
    async fn batch_insert_rejects_duplicate_ids_with_no_partial_write() {
        let pool = pool().await;
        let terms = vec![term("same"), term("same")];
        assert!(insert_terms_atomically(pool.clone(), &terms).await.is_err());
        assert!(fetch_terms(pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn empty_batch_is_a_noop() {
        let pool = pool().await;
        assert!(insert_terms_atomically(pool.clone(), &[])
            .await
            .unwrap()
            .is_empty());
        assert!(fetch_terms(pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn batch_commit_and_rollback_survive_reopening_an_on_disk_database() {
        use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
        use std::time::{SystemTime, UNIX_EPOCH};

        struct TempDir(std::path::PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = TempDir(
            std::env::temp_dir().join(format!("maus-term-batch-{}-{unique}", std::process::id())),
        );
        std::fs::create_dir(&dir.0).unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.0.join("terms.db"))
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("migrations/003_terms.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("migrations/012_terms_is_replacement.sql"))
            .execute(&pool)
            .await
            .unwrap();
        insert_terms_atomically(
            pool.clone(),
            &[term("committed-one"), term("committed-two")],
        )
        .await
        .unwrap();
        sqlx::query("CREATE TRIGGER reject_blocked BEFORE INSERT ON terms WHEN NEW.id = 'blocked' BEGIN SELECT RAISE(ABORT, 'injected failure'); END")
            .execute(&pool).await.unwrap();
        assert!(
            insert_terms_atomically(pool.clone(), &[term("rolled-back"), term("blocked")])
                .await
                .is_err()
        );
        pool.close().await;
        let reopened = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let rows = fetch_terms(reopened.clone()).await.unwrap();
        let mut ids = rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>();
        ids.sort_unstable();
        assert_eq!(ids, vec!["committed-one", "committed-two"]);
        reopened.close().await;
    }

    // Run only in the child launched by the process-termination tests.
    #[tokio::test]
    #[ignore]
    async fn child_batch_before_termination() {
        use std::io::Write;
        let path = std::env::var_os("MAUS_TEST_TERM_BATCH_DB")
            .expect("parent must provide an isolated test database");
        let mode = std::env::var("MAUS_TEST_TERM_BATCH_MODE").unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        if mode == "uncommitted" {
            // Same INSERT helper as the batch, held in an open transaction. The
            // child is killed after one row but before the transaction commits.
            let mut transaction = pool.begin().await.unwrap();
            insert_term_in_transaction(&mut transaction, &term("child-one"))
                .await
                .unwrap();
            println!("TERM_BATCH_CHILD_READY");
            std::io::stdout().flush().unwrap();
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            transaction.rollback().await.unwrap();
        } else if mode == "committed" {
            insert_terms_atomically(pool.clone(), &[term("child-one"), term("child-two")])
                .await
                .unwrap();
            println!("TERM_BATCH_CHILD_READY");
            std::io::stdout().flush().unwrap();
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        } else {
            panic!("unknown test mode");
        }
        pool.close().await;
    }

    #[tokio::test]
    async fn committed_batch_survives_writer_process_kill() {
        run_killed_writer("committed", &["child-one", "child-two"]).await;
    }

    #[tokio::test]
    async fn uncommitted_batch_is_rolled_back_after_writer_process_kill() {
        run_killed_writer("uncommitted", &[]).await;
    }

    async fn run_killed_writer(mode: &str, expected: &[&str]) {
        use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
        use std::io::{BufRead, BufReader};
        use std::process::Stdio;
        use std::time::{Duration, SystemTime, UNIX_EPOCH};

        struct TempDir(std::path::PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = TempDir(
            std::env::temp_dir().join(format!("maus-term-crash-{}-{unique}", std::process::id())),
        );
        std::fs::create_dir(&dir.0).unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.0.join("terms.db"))
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("migrations/003_terms.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("migrations/012_terms_is_replacement.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "db::term_queries::tests::child_batch_before_termination",
                "--ignored",
                "--nocapture",
            ])
            .env("MAUS_TEST_TERM_BATCH_DB", dir.0.join("terms.db"))
            .env("MAUS_TEST_TERM_BATCH_MODE", mode)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if line.contains("TERM_BATCH_CHILD_READY") {
                    let _ = sender.send(());
                    break;
                }
            }
        });
        let ready = receiver.recv_timeout(Duration::from_secs(10)).is_ok();
        let killed = child.kill();
        let status = child.wait().unwrap();
        reader.join().unwrap();
        assert!(ready, "child did not reach the chosen transaction point");
        killed.unwrap();
        assert!(!status.success());

        let reopened = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let rows = fetch_terms(reopened.clone()).await.unwrap();
        let mut ids = rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>();
        ids.sort_unstable();
        assert_eq!(ids, expected);
        reopened.close().await;
    }

    #[tokio::test]
    async fn stale_edits_cannot_restore_deleted_or_missing_rows() {
        let pool = pool().await;
        let original = term("one");
        insert_term(pool.clone(), &original).await.unwrap();
        let mut edited = original.clone();
        edited.source_value = "edited".to_string();
        update_term(pool.clone(), &edited).await.unwrap();
        delete_term(pool.clone(), &original.id).await.unwrap();
        assert!(matches!(
            update_term(pool.clone(), &original).await,
            Err(sqlx::Error::RowNotFound)
        ));
        assert!(fetch_terms(pool.clone()).await.unwrap().is_empty());
        assert!(matches!(
            update_term(pool, &term("missing")).await,
            Err(sqlx::Error::RowNotFound)
        ));
    }

    #[tokio::test]
    async fn update_cannot_set_the_delete_flag() {
        let pool = pool().await;
        let original = term("one");
        insert_term(pool.clone(), &original).await.unwrap();
        let mut edited = original;
        edited.is_deleted = true;
        edited.source_value = "updated".to_string();
        let saved = update_term(pool.clone(), &edited).await.unwrap();
        assert!(!saved.is_deleted);
        let rows = fetch_terms(pool).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].source_value, "updated");
    }
}
