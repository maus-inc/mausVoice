//! Dictionary writes fenced against a local-data clear that overtakes IPC.
use sqlx::SqlitePool;

use crate::domain::Term;

use super::{local_data_write_gate, term_queries};

pub async fn create_term(
    pool: SqlitePool,
    term: &Term,
    generation: u64,
) -> Result<Term, sqlx::Error> {
    let _guard = local_data_write_gate::lock_local_data_write(Some(generation)).await?;
    term_queries::insert_term(pool, term).await
}

pub async fn create_batch(
    pool: SqlitePool,
    terms: &[Term],
    generation: u64,
) -> Result<Vec<Term>, sqlx::Error> {
    let _guard = local_data_write_gate::lock_local_data_write(Some(generation)).await?;
    term_queries::insert_terms_atomically(pool, terms).await
}

pub async fn update_term(
    pool: SqlitePool,
    term: &Term,
    generation: u64,
) -> Result<Term, sqlx::Error> {
    let _guard = local_data_write_gate::lock_local_data_write(Some(generation)).await?;
    term_queries::update_term(pool, term).await
}
pub async fn delete_term(pool: SqlitePool, id: &str, generation: u64) -> Result<(), sqlx::Error> {
    let _guard = local_data_write_gate::lock_local_data_write(Some(generation)).await?;
    term_queries::delete_term(pool, id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    fn term(id: &str) -> Term {
        Term {
            id: id.into(),
            created_at: 1,
            created_by_user_id: String::new(),
            source_value: id.into(),
            destination_value: String::new(),
            is_replacement: false,
            is_deleted: false,
        }
    }

    #[tokio::test]
    async fn delayed_old_generation_cannot_insert_after_a_completed_clear() {
        let _test_guard = local_data_write_gate::TEST_LOCK.lock().await;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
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
        let old = local_data_write_gate::current_write_generation().unwrap();
        create_batch(pool.clone(), &[term("before-clear")], old)
            .await
            .unwrap();
        let clear = local_data_write_gate::begin_local_data_clear()
            .await
            .unwrap();
        sqlx::query("DELETE FROM terms")
            .execute(&pool)
            .await
            .unwrap();
        clear.mark_ready_for_frontend_completion();
        drop(clear);
        local_data_write_gate::complete_local_data_clear()
            .await
            .unwrap();
        assert!(create_batch(pool.clone(), &[term("stale-batch")], old)
            .await
            .is_err());
        assert!(create_term(pool.clone(), &term("stale-single"), old)
            .await
            .is_err());
        assert!(term_queries::fetch_terms(pool.clone())
            .await
            .unwrap()
            .is_empty());
        let fresh = local_data_write_gate::current_write_generation().unwrap();
        assert_ne!(old, fresh);
        create_batch(pool.clone(), &[term("fresh-batch")], fresh)
            .await
            .unwrap();
        create_term(pool.clone(), &term("fresh-single"), fresh)
            .await
            .unwrap();
        assert_eq!(term_queries::fetch_terms(pool).await.unwrap().len(), 2);
    }
    #[tokio::test]
    async fn delayed_old_edits_and_deletes_cannot_touch_recreated_id_after_clear() {
        let _test_guard = local_data_write_gate::TEST_LOCK.lock().await;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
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
        let old = local_data_write_gate::current_write_generation().unwrap();
        create_term(pool.clone(), &term("same-id"), old)
            .await
            .unwrap();
        let clear = local_data_write_gate::begin_local_data_clear()
            .await
            .unwrap();
        sqlx::query("DELETE FROM terms")
            .execute(&pool)
            .await
            .unwrap();
        clear.mark_ready_for_frontend_completion();
        drop(clear);
        local_data_write_gate::complete_local_data_clear()
            .await
            .unwrap();
        let fresh = local_data_write_gate::current_write_generation().unwrap();
        let mut replacement = term("same-id");
        replacement.source_value = "new data".into();
        create_term(pool.clone(), &replacement, fresh)
            .await
            .unwrap();
        let mut stale = replacement.clone();
        stale.source_value = "stale data".into();
        assert!(update_term(pool.clone(), &stale, old).await.is_err());
        assert!(delete_term(pool.clone(), &replacement.id, old)
            .await
            .is_err());
        let rows = term_queries::fetch_terms(pool.clone()).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].source_value, "new data");
        let mut fresh_edit = replacement.clone();
        fresh_edit.source_value = "fresh edit".into();
        update_term(pool.clone(), &fresh_edit, fresh).await.unwrap();
        assert_eq!(
            term_queries::fetch_terms(pool.clone()).await.unwrap()[0].source_value,
            "fresh edit"
        );
        delete_term(pool.clone(), &replacement.id, fresh)
            .await
            .unwrap();
        assert!(term_queries::fetch_terms(pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn pre_restore_dictionary_commands_cannot_mutate_replaced_rows() {
        let _test_guard = local_data_write_gate::TEST_LOCK.lock().await;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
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
        let old = local_data_write_gate::current_write_generation().unwrap();
        create_term(pool.clone(), &term("same-id"), old)
            .await
            .unwrap();
        let restore = local_data_write_gate::begin_local_data_restore()
            .await
            .unwrap();
        // This is an in-memory simulation of replacement under the native gate,
        // not the backup restore implementation or an encrypted database.
        sqlx::query("DELETE FROM terms")
            .execute(&pool)
            .await
            .unwrap();
        let mut restored = term("same-id");
        restored.source_value = "restored data".into();
        term_queries::insert_term(pool.clone(), &restored)
            .await
            .unwrap();
        restore.hold_for_frontend();
        assert!(local_data_write_gate::current_write_generation().is_none());
        assert!(update_term(pool.clone(), &term("same-id"), old)
            .await
            .is_err());
        local_data_write_gate::complete_local_data_restore()
            .await
            .unwrap();
        assert!(create_term(pool.clone(), &term("stale-new"), old)
            .await
            .is_err());
        assert!(create_batch(pool.clone(), &[term("stale-batch")], old)
            .await
            .is_err());
        assert!(update_term(pool.clone(), &term("same-id"), old)
            .await
            .is_err());
        assert!(delete_term(pool.clone(), "same-id", old).await.is_err());
        let rows = term_queries::fetch_terms(pool.clone()).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].source_value, "restored data");
        let fresh = local_data_write_gate::current_write_generation().unwrap();
        assert_ne!(old, fresh);
        restored.source_value = "fresh edit".into();
        update_term(pool.clone(), &restored, fresh).await.unwrap();
        assert_eq!(
            term_queries::fetch_terms(pool.clone()).await.unwrap()[0].source_value,
            "fresh edit"
        );
        delete_term(pool.clone(), "same-id", fresh).await.unwrap();
        assert!(term_queries::fetch_terms(pool).await.unwrap().is_empty());
    }
}
