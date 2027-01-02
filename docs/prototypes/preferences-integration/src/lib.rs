#![allow(dead_code)]

// A type-only stand-in for tauri-plugin-sql's migration record; SQL strings and
// ordering come from the actual desktop db/mod.rs at build time.
mod tauri_plugin_sql {
    pub enum MigrationKind {
        Up,
    }
    pub struct Migration {
        pub version: i64,
        pub description: &'static str,
        pub sql: &'static str,
        pub kind: MigrationKind,
    }
}

mod domain {
    pub mod preferences {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../apps/desktop/src-tauri/src/domain/preferences.rs"
        ));
    }
    pub use preferences::{normalize_pill_loading_indicator, UserPreferences};
}

mod db {
    use crate::tauri_plugin_sql;
    include!(concat!(env!("OUT_DIR"), "/migrations.rs"));
    pub mod preferences_queries {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../apps/desktop/src-tauri/src/db/preferences_queries.rs"
        ));
    }
}

#[cfg(test)]
mod integration_tests {
    use crate::db::{
        migrations,
        preferences_queries::{fetch_user_preferences, upsert_user_preferences},
    };
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn migration_103_preserves_existing_preferences_and_supports_profile_updates() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let migrations = migrations();
        let versions: Vec<_> = migrations.iter().map(|m| m.version).collect();
        assert!(versions.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(versions.contains(&103));
        // Tracks the production list. A new migration fails this on purpose so
        // the prototype is re-run against the current schema.
        assert_eq!(versions.last(), Some(&106));
        for migration in migrations.iter().filter(|m| m.version < 103) {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("migration {}: {error}", migration.version));
        }
        sqlx::query("INSERT INTO user_preferences (user_id, preferred_microphone) VALUES (?, ?)")
            .bind("synthetic-user")
            .bind("synthetic-microphone")
            .execute(&pool)
            .await
            .unwrap();
        for migration in migrations.iter().filter(|m| m.version >= 103) {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("migration {}: {error}", migration.version));
        }
        let mut preferences = fetch_user_preferences(pool.clone(), "synthetic-user")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            preferences.preferred_microphone.as_deref(),
            Some("synthetic-microphone")
        );
        assert_eq!(preferences.local_style_profiles, None);
        assert!(!preferences.voice_activation_enabled);
        let profile = r#"{"default":{"register":"formal"}}"#;
        preferences.local_style_profiles = Some(profile.into());
        let saved = upsert_user_preferences(pool.clone(), &preferences)
            .await
            .unwrap();
        assert_eq!(saved.local_style_profiles.as_deref(), Some(profile));
        let loaded = fetch_user_preferences(pool, "synthetic-user")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(loaded.local_style_profiles.as_deref(), Some(profile));
        assert_eq!(
            loaded.preferred_microphone.as_deref(),
            Some("synthetic-microphone")
        );
    }
}
