//! Shared fixtures for the database unit tests.

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

/// A one-connection in-memory pool with foreign keys enforced.
///
/// One connection, because `sqlite::memory:` is per-connection and the pragma is
/// too: a second connection would be a second, empty database with foreign keys
/// off. `in_memory(true)`, NOT `.filename("sqlite::memory:")`. The latter looks
/// right and is not: `SqlitePoolOptions::connect` special-cases that string,
/// while `filename` takes it as a literal path and SQLite then tries to create
/// a file with that name. Measured: code 14, "unable to open database file".
pub(crate) async fn in_memory_pool() -> SqlitePool {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .in_memory(true)
                .foreign_keys(true),
        )
        .await
        .expect("connect")
}
