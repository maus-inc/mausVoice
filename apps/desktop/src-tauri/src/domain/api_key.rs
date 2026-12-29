use serde::{Deserialize, Serialize};

pub const MAX_CUSTOM_STREAMING_CONFIG_BYTES: usize = 64 * 1_024;

pub fn validate_custom_streaming_config_size(config: Option<&str>) -> Result<(), String> {
    if config.is_some_and(|value| value.len() > MAX_CUSTOM_STREAMING_CONFIG_BYTES) {
        return Err("Custom streaming configuration must not exceed 64 KiB.".to_string());
    }
    Ok(())
}

const CREDENTIAL_SEGMENTS: &[&str] = &[
    "apikey",
    "auth",
    "authorization",
    "bearer",
    "cookie",
    "credential",
    "hmac",
    "jwt",
    "key",
    "pass",
    "passwd",
    "passphrase",
    "password",
    "pwd",
    "secret",
    "sig",
    "signature",
    "token",
];
const CREDENTIAL_PAIRS: &[&str] = &["access-key", "access-token", "api-key", "client-secret"];
const AUTH_SETTINGS_FIELDS: &[&str] = &[
    "type",
    "tokenurl",
    "tokenpath",
    "tokenpayload",
    "tokentarget",
    "headername",
    "parametername",
    "protocolprefix",
    "timeoutms",
];
const CREDENTIAL_CONFIG_ERROR: &str = concat!(
    "Custom streaming configuration cannot persist credentials outside the encrypted ",
    "API-key field."
);

fn credential_segments(name: &str) -> Vec<String> {
    let mut normalized = String::new();
    let mut previous = None;
    for character in name.chars() {
        if previous.is_some_and(|previous: char| {
            (previous.is_ascii_lowercase() || previous.is_ascii_digit())
                && character.is_ascii_uppercase()
        }) {
            normalized.push('-');
        }
        if character.is_ascii_alphanumeric() {
            normalized.push(character.to_ascii_lowercase());
        } else if !normalized.ends_with('-') {
            normalized.push('-');
        }
        previous = Some(character);
    }
    normalized
        .split('-')
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect()
}

fn is_credential_field_name(name: &str) -> bool {
    let lowercase = name.to_ascii_lowercase();
    if matches!(
        lowercase.as_str(),
        "api-key"
            | "authorization"
            | "proxy-authorization"
            | "x-api-key"
            | "x-auth-token"
            | "x-goog-api-key"
            | "access_token"
            | "api_key"
            | "apikey"
            | "auth"
            | "jwt"
            | "key"
            | "token"
    ) {
        return true;
    }
    let segments = credential_segments(name);
    segments
        .iter()
        .any(|segment| CREDENTIAL_SEGMENTS.contains(&segment.as_str()))
        || segments
            .windows(2)
            .any(|pair| CREDENTIAL_PAIRS.contains(&format!("{}-{}", pair[0], pair[1]).as_str()))
}

fn canonical_field_name(name: &str) -> String {
    name.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

fn has_credential_fields(value: &serde_json::Value, in_auth: bool) -> bool {
    match value {
        serde_json::Value::Array(values) => values
            .iter()
            .any(|value| has_credential_fields(value, false)),
        serde_json::Value::Object(fields) => fields.iter().any(|(name, nested)| {
            let canonical = canonical_field_name(name);
            if !in_auth && name == "auth" {
                return has_credential_fields(nested, true);
            }
            if in_auth && AUTH_SETTINGS_FIELDS.contains(&canonical.as_str()) {
                // The key names a setting rather than a credential, but its
                // value is still scanned: a malformed value such as
                // `headerName: {"api_key": "..."}` must not reach storage.
                return has_credential_fields(nested, false);
            }
            is_credential_field_name(name) || has_credential_fields(nested, false)
        }),
        _ => false,
    }
}

fn validate_urls(value: &serde_json::Value) -> Result<(), String> {
    match value {
        serde_json::Value::Array(values) => {
            for value in values {
                validate_urls(value)?;
            }
        }
        serde_json::Value::Object(fields) => {
            for (name, nested) in fields {
                if matches!(
                    canonical_field_name(name).as_str(),
                    "endpointurl" | "tokenurl"
                ) {
                    validate_credential_url(nested)?;
                } else {
                    validate_urls(nested)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn validate_credential_url(value: &serde_json::Value) -> Result<(), String> {
    let Some(value) = value.as_str() else {
        return Err("Custom streaming endpoint URLs must be strings.".to_string());
    };
    let url = url::Url::parse(value)
        .map_err(|_| "Custom streaming endpoint URL must be valid.".to_string())?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url
            .query_pairs()
            .any(|(name, _)| is_credential_field_name(&name))
    {
        return Err(CREDENTIAL_CONFIG_ERROR.to_string());
    }
    Ok(())
}

/// Enforce the storage boundary as well as the renderer's immediate feedback:
/// custom provider headers, query keys, endpoint URLs, and arbitrary JSON
/// payloads are stored in plaintext, so credential-bearing fields must use the
/// separately encrypted API-key column instead.
pub fn normalize_custom_streaming_config(config: Option<&str>) -> Result<Option<String>, String> {
    validate_custom_streaming_config_size(config)?;
    let Some(config) = config.filter(|value| !value.trim().is_empty()) else {
        return Ok(config.map(str::to_string));
    };
    let value: serde_json::Value = serde_json::from_str(config)
        .map_err(|_| "Custom streaming configuration must be valid JSON.".to_string())?;
    let Some(fields) = value.as_object() else {
        return Err("Custom streaming configuration must be a JSON object.".to_string());
    };
    for name in [
        "auth",
        "headers",
        "queryParams",
        "initialization",
        "finalization",
    ] {
        if fields.get(name).is_some_and(|value| !value.is_object()) {
            return Err(format!(
                "Custom streaming configuration field {name} must be a JSON object."
            ));
        }
    }
    if fields
        .get("keepalive")
        .is_some_and(|value| !value.is_null() && !value.is_object())
    {
        return Err("Custom streaming keepalive must be an object or null.".to_string());
    }

    validate_urls(&value)?;
    if has_credential_fields(&value, false) {
        return Err(CREDENTIAL_CONFIG_ERROR.to_string());
    }
    Ok(Some(value.to_string()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ApiKeyCredentialStatus {
    Usable,
    NeedsReentry,
    InvalidFormat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ApiKeyCredentialIssue {
    LegacyEncryption,
    DecryptionFailed,
    MissingKey,
    InvalidKeyFormat,
    MissingEndpoint,
    MissingRegion,
}

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ApiKey {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub created_at: i64,
    pub salt: String,
    pub key_hash: String,
    pub key_ciphertext: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_suffix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_processing_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "openRouterConfig")]
    pub openrouter_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub azure_region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_v1_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_streaming_config: Option<String>,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyCreateRequest {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub azure_region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_v1_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_streaming_config: Option<String>,
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyUpdateRequest {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_processing_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "openRouterConfig")]
    pub openrouter_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub azure_region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_v1_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clear_transcription_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_streaming_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clear_custom_streaming_config: Option<bool>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyView {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_suffix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_full: Option<String>,
    pub credential_status: ApiKeyCredentialStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_issue: Option<ApiKeyCredentialIssue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_processing_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "openRouterConfig")]
    pub openrouter_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub azure_region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_v1_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_streaming_config: Option<String>,
}

impl From<ApiKey> for ApiKeyView {
    fn from(api_key: ApiKey) -> Self {
        Self {
            id: api_key.id,
            name: api_key.name,
            provider: api_key.provider,
            created_at: api_key.created_at,
            key_suffix: api_key.key_suffix,
            key_full: None,
            credential_status: ApiKeyCredentialStatus::NeedsReentry,
            credential_issue: Some(ApiKeyCredentialIssue::MissingKey),
            transcription_model: api_key.transcription_model,
            post_processing_model: api_key.post_processing_model,
            openrouter_config: api_key.openrouter_config,
            base_url: api_key.base_url,
            azure_region: api_key.azure_region,
            include_v1_path: api_key.include_v1_path,
            transcription_path: api_key.transcription_path,
            custom_streaming_config: api_key.custom_streaming_config,
        }
    }
}

impl ApiKeyView {
    pub fn with_credential_state(
        mut self,
        key: Option<String>,
        status: ApiKeyCredentialStatus,
        issue: Option<ApiKeyCredentialIssue>,
    ) -> Self {
        self.key_full = key;
        self.credential_status = status;
        self.credential_issue = issue;
        self
    }
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_custom_streaming_config, validate_custom_streaming_config_size,
        ApiKeyCreateRequest, MAX_CUSTOM_STREAMING_CONFIG_BYTES,
    };
    use serde_json::{json, Value};

    fn valid_custom_config() -> Value {
        json!({
            "protocol": "custom-websocket",
            "endpointUrl": "wss://speech.example.test/listen",
            "auth": {
                "type": "temporary-token",
                "tokenUrl": "https://api.openai.com/auth?tenant=demo",
                "tokenPath": "data.token",
                "tokenPayload": { "model": "transcribe" },
                "tokenTarget": "bearer",
                "timeoutMs": 5000
            },
            "headers": {},
            "queryParams": {},
            "initialization": { "payload": { "model": "transcribe" } },
            "finalization": { "payload": null },
            "keepalive": null
        })
    }

    #[test]
    fn custom_streaming_config_size_is_bounded_in_utf8_bytes() {
        assert!(validate_custom_streaming_config_size(None).is_ok());
        assert!(validate_custom_streaming_config_size(Some("{}")).is_ok());

        let at_limit = "a".repeat(MAX_CUSTOM_STREAMING_CONFIG_BYTES);
        assert!(validate_custom_streaming_config_size(Some(&at_limit)).is_ok());

        let oversized = format!("{}é", "a".repeat(MAX_CUSTOM_STREAMING_CONFIG_BYTES - 1));
        assert_eq!(
            validate_custom_streaming_config_size(Some(&oversized)),
            Err("Custom streaming configuration must not exceed 64 KiB.".to_string())
        );
    }

    #[test]
    fn config_storage_gate_rejects_credentials_in_headers_queries_urls_and_payloads() {
        let mut value = valid_custom_config();
        value["headers"]["X-Customer-Access-Key"] = json!("plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["queryParams"]["providerAccessKey"] = json!("plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["endpointUrl"] =
            json!("wss://speech.example.test/listen?access_key=plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["auth"]["tokenUrl"] = json!("https://api.example.test/token#plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["initialization"]["payload"]["privateKey"] = json!("plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["auth"]["tokenPayload"]["api_key"] = json!("plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        for header in [
            "Cookie",
            "X-Webhook-Signature",
            "X-Provider-Passphrase",
            "PWD",
        ] {
            let mut value = valid_custom_config();
            value["headers"][header] = json!("plaintext-secret");
            assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());
        }

        let mut value = valid_custom_config();
        value["queryParams"]["sig"] = json!("signed-url-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["endpointUrl"] =
            json!("wss://speech.example.test/listen?X-Goog-Signature=signed-url-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());
    }

    #[test]
    fn encrypted_auth_metadata_and_noncredential_values_remain_valid() {
        let mut value = valid_custom_config();
        value["auth"]["tokenTarget"] = json!("header");
        value["auth"]["headerName"] = json!("X-Access-Key");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_ok());
    }

    #[test]
    fn config_storage_gate_rejects_credentials_nested_in_auth_metadata_fields() {
        for field in ["headerName", "parameterName", "tokenTarget", "type"] {
            let mut value = valid_custom_config();
            value["auth"][field] = json!({ "api_key": "plaintext-secret" });
            assert!(
                normalize_custom_streaming_config(Some(&value.to_string())).is_err(),
                "auth.{field} must not carry a credential into storage"
            );
        }

        let mut value = valid_custom_config();
        value["auth"]["HeaderName"] = json!({ "api_key": "plaintext-secret" });
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());
    }

    #[test]
    fn config_normalization_drops_shadowed_secret_fields_before_storage() {
        let config = valid_custom_config().to_string();
        let duplicate = format!(
            r#"{{"headers":{{"X-Api-Key":"plaintext-secret"}},{}"#,
            &config[1..]
        );
        let normalized = normalize_custom_streaming_config(Some(&duplicate))
            .expect("valid config")
            .expect("config present");
        assert!(!normalized.contains("plaintext-secret"));
        assert!(serde_json::from_str::<Value>(&normalized).is_ok());
    }

    #[test]
    fn url_security_checks_are_case_insensitive_for_field_names() {
        let mut value = valid_custom_config();
        value["EndpointURL"] = json!("wss://speech.example.test/listen?token=plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());

        let mut value = valid_custom_config();
        value["auth"]["TokenURL"] =
            json!("https://api.example.test/token?api_key=plaintext-secret");
        assert!(normalize_custom_streaming_config(Some(&value.to_string())).is_err());
    }

    #[test]
    fn create_request_accepts_an_optional_transcription_model() {
        let mut json = serde_json::json!({
            "id": "id", "name": "Name", "provider": "assemblyai", "key": "fixture",
            "transcriptionModel": "custom-model"
        });
        let with_model: ApiKeyCreateRequest = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(
            with_model.transcription_model.as_deref(),
            Some("custom-model")
        );
        json.as_object_mut().unwrap().remove("transcriptionModel");
        let without_model: ApiKeyCreateRequest = serde_json::from_value(json).unwrap();
        assert_eq!(without_model.transcription_model, None);
    }
}
