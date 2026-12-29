use sqlx::{Row, SqlitePool};

use crate::domain::{ApiKey, ApiKeyUpdateRequest};

pub async fn insert_api_key(pool: SqlitePool, api_key: &ApiKey) -> Result<ApiKey, sqlx::Error> {
    sqlx::query(
        "INSERT INTO api_keys (id, name, provider, created_at, salt, key_hash, key_ciphertext, key_suffix, transcription_model, post_processing_model, openrouter_config, base_url, azure_region, include_v1_path, transcription_path, custom_streaming_config)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
    )
    .bind(&api_key.id)
    .bind(&api_key.name)
    .bind(&api_key.provider)
    .bind(api_key.created_at)
    .bind(&api_key.salt)
    .bind(&api_key.key_hash)
    .bind(&api_key.key_ciphertext)
    .bind(&api_key.key_suffix)
    .bind(&api_key.transcription_model)
    .bind(&api_key.post_processing_model)
    .bind(&api_key.openrouter_config)
    .bind(&api_key.base_url)
    .bind(&api_key.azure_region)
    .bind(api_key.include_v1_path)
    .bind(api_key.transcription_path.as_ref())
    .bind(&api_key.custom_streaming_config)
    .execute(&pool)
    .await?;

    Ok(api_key.clone())
}

pub async fn fetch_api_keys(pool: SqlitePool) -> Result<Vec<ApiKey>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, name, provider, created_at, salt, key_hash, key_ciphertext, key_suffix, transcription_model, post_processing_model, openrouter_config, base_url, azure_region, include_v1_path, transcription_path, custom_streaming_config
         FROM api_keys
         ORDER BY created_at DESC",
    )
    .fetch_all(&pool)
    .await?;

    let api_keys = rows
        .into_iter()
        .map(|row| ApiKey {
            id: row.get::<String, _>("id"),
            name: row.get::<String, _>("name"),
            provider: row.get::<String, _>("provider"),
            created_at: row.get::<i64, _>("created_at"),
            salt: row.get::<String, _>("salt"),
            key_hash: row.get::<String, _>("key_hash"),
            key_ciphertext: row.get::<String, _>("key_ciphertext"),
            key_suffix: row.get::<Option<String>, _>("key_suffix"),
            transcription_model: row.get::<Option<String>, _>("transcription_model"),
            post_processing_model: row.get::<Option<String>, _>("post_processing_model"),
            openrouter_config: row.get::<Option<String>, _>("openrouter_config"),
            base_url: row.get::<Option<String>, _>("base_url"),
            azure_region: row.get::<Option<String>, _>("azure_region"),
            include_v1_path: row.get::<Option<bool>, _>("include_v1_path"),
            transcription_path: row.get::<Option<String>, _>("transcription_path"),
            custom_streaming_config: row.get::<Option<String>, _>("custom_streaming_config"),
        })
        .collect();

    Ok(api_keys)
}

pub async fn update_api_key(
    pool: SqlitePool,
    request: &ApiKeyUpdateRequest,
    salt: Option<&str>,
    key_hash: Option<&str>,
    key_ciphertext: Option<&str>,
    key_suffix: Option<&str>,
) -> Result<(), sqlx::Error> {
    let (should_update_transcription_path, new_transcription_path) =
        if request.clear_transcription_path == Some(true) {
            (true, None)
        } else if let Some(ref path) = request.transcription_path {
            let trimmed = path.trim();
            if trimmed.is_empty() {
                (true, None)
            } else {
                (true, Some(trimmed.to_string()))
            }
        } else {
            (false, None)
        };

    let (should_update_custom_config, new_custom_config) =
        if request.clear_custom_streaming_config == Some(true) {
            (true, None)
        } else if let Some(config) = request.custom_streaming_config.as_ref() {
            let trimmed = config.trim();
            if trimmed.is_empty() {
                (true, None)
            } else {
                (true, Some(trimmed.to_string()))
            }
        } else {
            (false, None)
        };

    sqlx::query(
        "UPDATE api_keys SET
            name = CASE WHEN ?2 IS NOT NULL THEN ?2 ELSE name END,
            salt = CASE WHEN ?3 IS NOT NULL THEN ?3 ELSE salt END,
            key_hash = CASE WHEN ?4 IS NOT NULL THEN ?4 ELSE key_hash END,
            key_ciphertext = CASE WHEN ?5 IS NOT NULL THEN ?5 ELSE key_ciphertext END,
            key_suffix = CASE WHEN ?3 IS NOT NULL THEN ?6 ELSE key_suffix END,
            transcription_model = CASE WHEN ?7 IS NOT NULL THEN ?7 ELSE transcription_model END,
            post_processing_model = CASE WHEN ?8 IS NOT NULL THEN ?8 ELSE post_processing_model END,
            openrouter_config = CASE WHEN ?9 IS NOT NULL THEN ?9 ELSE openrouter_config END,
            base_url = CASE WHEN ?10 IS NOT NULL THEN ?10 ELSE base_url END,
            azure_region = CASE WHEN ?11 IS NOT NULL THEN ?11 ELSE azure_region END,
            include_v1_path = CASE WHEN ?12 IS NOT NULL THEN ?12 ELSE include_v1_path END,
            transcription_path = CASE WHEN ?13 THEN ?14 ELSE transcription_path END,
            custom_streaming_config = CASE WHEN ?15 THEN ?16 ELSE custom_streaming_config END
         WHERE id = ?1",
    )
    .bind(&request.id)
    .bind(&request.name)
    .bind(salt)
    .bind(key_hash)
    .bind(key_ciphertext)
    .bind(key_suffix)
    .bind(&request.transcription_model)
    .bind(&request.post_processing_model)
    .bind(&request.openrouter_config)
    .bind(&request.base_url)
    .bind(&request.azure_region)
    .bind(request.include_v1_path)
    .bind(should_update_transcription_path)
    .bind(new_transcription_path.as_deref())
    .bind(should_update_custom_config)
    .bind(new_custom_config.as_deref())
    .execute(&pool)
    .await?;

    Ok(())
}

pub async fn delete_api_key(pool: SqlitePool, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM api_keys
         WHERE id = ?1",
    )
    .bind(id)
    .execute(&pool)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{fetch_api_keys, insert_api_key};
    use crate::db::test_support::in_memory_pool;
    use crate::domain::ApiKey;

    #[tokio::test]
    async fn insert_persists_the_transcription_model() {
        let pool = in_memory_pool().await;
        sqlx::query("CREATE TABLE api_keys (id TEXT PRIMARY KEY, name TEXT, provider TEXT, created_at INTEGER, salt TEXT, key_hash TEXT, key_ciphertext TEXT, key_suffix TEXT, transcription_model TEXT, post_processing_model TEXT, openrouter_config TEXT, base_url TEXT, azure_region TEXT, include_v1_path BOOLEAN, transcription_path TEXT, custom_streaming_config TEXT)")
            .execute(&pool).await.unwrap();
        let key = ApiKey {
            id: "model-key".into(),
            name: "Model key".into(),
            provider: "assemblyai".into(),
            created_at: 1,
            salt: "salt".into(),
            key_hash: "hash".into(),
            key_ciphertext: "ciphertext".into(),
            key_suffix: None,
            transcription_model: Some("custom-model".into()),
            post_processing_model: None,
            openrouter_config: None,
            base_url: None,
            azure_region: None,
            include_v1_path: None,
            transcription_path: None,
            custom_streaming_config: None,
        };
        insert_api_key(pool.clone(), &key).await.unwrap();
        let keys = fetch_api_keys(pool).await.unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].transcription_model.as_deref(), Some("custom-model"));
    }
}
