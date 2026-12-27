use base64::{engine::general_purpose, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use url::Url;

use crate::domain::{ApiKeyCredentialIssue, ApiKeyCredentialStatus};

const SECRET_ENV: &str = "MAUSVOICE_API_KEY_SECRET";
const XNONCE_LEN: usize = 24;
// Upstream Voquill generated 16-byte salts for its SHA-256 XOR keystream
// cipher, whereas mausVoice uses 24-byte XChaCha20-Poly1305 nonces. Detecting
// that exact length lets callers tell users *why* a migrated key must be
// re-entered instead of showing a generic failure or pretending it works.
const LEGACY_VOQUILL_SALT_LEN: usize = 16;

static RUNTIME_SECRET: OnceLock<Vec<u8>> = OnceLock::new();
static LEGACY_FALLBACK_SECRET: OnceLock<Vec<u8>> = OnceLock::new();
static PRE_INSTALL_FALLBACK_SECRET: OnceLock<Vec<u8>> = OnceLock::new();
static LOGGED_FALLBACK: OnceLock<()> = OnceLock::new();
static FALLBACK_SECRET_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The file that holds the per-install fallback secret on a host with no device id.
const FALLBACK_SECRET_FILE: &str = "api-key-fallback.secret";
/// The secret file is 32 random bytes, so anything shorter is a truncated or foreign file.
const FALLBACK_SECRET_LEN: usize = 32;

/// Point the built-in fallback at the directory that holds the per-install secret.
///
/// Called once from app setup with the app config directory. The fallback is only reached
/// on a host where the OS exposes no device id, and there a secret derived from the user
/// profile alone is the same value on every machine that shares a user name, which means a
/// copied database decrypts anywhere. A random file kept beside the config, outside the
/// database, gives that host a secret that does not travel with the data. The first call
/// wins; a second is ignored rather than silently moving the secret.
pub fn init_fallback_secret_dir(dir: PathBuf) {
    let _ = FALLBACK_SECRET_DIR.set(dir);
}

/// Read the per-install fallback secret, creating it on first use.
///
/// Created with `create_new` and mode 0600 so two processes starting together cannot pick
/// different secrets, and so the file is not readable by another account. A create that
/// loses the race re-reads the winner's file, which is what keeps both processes agreeing.
fn persisted_fallback_secret(dir: &Path) -> std::io::Result<Vec<u8>> {
    let path = dir.join(FALLBACK_SECRET_FILE);
    if let Ok(bytes) = std::fs::read(&path) {
        if bytes.len() >= FALLBACK_SECRET_LEN {
            return Ok(bytes);
        }
    }
    std::fs::create_dir_all(dir)?;
    let mut secret = vec![0u8; FALLBACK_SECRET_LEN];
    OsRng.fill_bytes(&mut secret);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&path) {
        Ok(mut file) => {
            use std::io::Write;
            file.write_all(&secret)?;
            file.sync_all()?;
            Ok(secret)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => std::fs::read(&path),
        Err(error) => Err(error),
    }
}

/// The device fallback derivation. `machine` is the OS device id and `install` the
/// per-install secret for a host that has none.
///
/// The label stays `v1` on purpose. Rows written before this existed hashed the same label
/// with the machine id, or with neither machine id nor install secret, and changing the
/// label would make every one of them undecryptable.
fn derive_device_fallback_secret(machine: Option<&str>, install: Option<&[u8]>) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(b"mausvoice-device-fallback-v1");
    if let Some(machine) = machine {
        hasher.update(machine.as_bytes());
    }
    if let Some(install) = install {
        hasher.update(install);
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        hasher.update(home.as_bytes());
    }
    if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME")) {
        hasher.update(user.as_bytes());
    }
    hasher.finalize().to_vec()
}

/// The derivation a no-device-id host used before the per-install secret existed.
fn pre_install_fallback_secret() -> &'static [u8] {
    PRE_INSTALL_FALLBACK_SECRET
        .get_or_init(|| derive_device_fallback_secret(None, None))
        .as_slice()
}

// The pre-machine-id fallback derivation, for decrypting credentials that were
// persisted before commit 79434736 added the machine identifier to the fallback
// secret. `runtime_secret()` hashes the label + machine id + home + user; this
// mirrors the older label + home + user derivation (no machine id) so rows
// written under that fallback remain decryptable after upgrade.
fn legacy_fallback_secret() -> &'static [u8] {
    LEGACY_FALLBACK_SECRET
        .get_or_init(|| {
            let mut hasher = Sha256::new();
            hasher.update(b"mausvoice-local-dev-fallback-v1");
            if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
                hasher.update(home.as_bytes());
            }
            if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME")) {
                hasher.update(user.as_bytes());
            }
            hasher.finalize().to_vec()
        })
        .as_slice()
}

pub struct ProtectedApiKey {
    // Holds the per-record XChaCha20-Poly1305 nonce (kept under the existing
    // `salt` column name to avoid a schema migration).
    pub salt_b64: String,
    pub hash_b64: String,
    pub ciphertext_b64: String,
    pub key_suffix: Option<String>,
}

// Prefers a value baked in at build time (option_env!), then a runtime env var.
// Falls back to a built-in secret so running from source never hard-fails;
// setting MAUSVOICE_API_KEY_SECRET at build time is recommended for shipped builds.
pub fn runtime_secret() -> &'static [u8] {
    RUNTIME_SECRET
        .get_or_init(|| {
            if let Some(value) = option_env!("MAUSVOICE_API_KEY_SECRET") {
                if !value.is_empty() {
                    return value.as_bytes().to_vec();
                }
            }
            match std::env::var(SECRET_ENV) {
                Ok(value) if !value.is_empty() => value.into_bytes(),
                _ => {
                    LOGGED_FALLBACK.get_or_init(|| {
                        log::warn!(
                            "{SECRET_ENV} not set; using a per-machine fallback secret. Set this \
                             at build time to protect stored API keys at rest."
                        );
                    });
                    {
                        // Fallback secret. Instead of a static published default, derive it from
                        // the host's stable device id (Windows MachineGuid / macOS IOPlatformUUID /
                        // Linux machine-id) plus the user profile, so the secret is unique per
                        // machine and does not travel with the database. A copied DB cannot be
                        // decrypted on another host without its machine id.
                        // A device id is the strongest material and does not travel with the
                        // data. A host that exposes none gets a random per-install secret kept
                        // beside the config instead; before that, such a host hashed its user
                        // profile alone, which a copied database carries with it.
                        let machine = crate::system::machine_id::machine_id();
                        let install = if machine.is_some() {
                            None
                        } else {
                            FALLBACK_SECRET_DIR.get().and_then(|dir| {
                                persisted_fallback_secret(dir)
                                    .map_err(|error| {
                                        log::warn!(
                                            "could not read the per-install fallback secret: {error}"
                                        );
                                        error
                                    })
                                    .ok()
                            })
                        };
                        derive_device_fallback_secret(machine, install.as_deref())
                    }
                }
            }
        })
        .as_slice()
}

pub fn protect_api_key(key: &str) -> ProtectedApiKey {
    let secret = runtime_secret();
    let nonce = generate_nonce();
    let cipher = cipher_for(secret, &nonce);
    let ciphertext = cipher
        .encrypt(XNonce::from_slice(&nonce), key.as_bytes())
        .expect("XChaCha20-Poly1305 encryption failed");

    ProtectedApiKey {
        salt_b64: general_purpose::STANDARD.encode(nonce),
        hash_b64: general_purpose::STANDARD.encode(hash_key(secret, &nonce, key.as_bytes())),
        ciphertext_b64: general_purpose::STANDARD.encode(ciphertext),
        key_suffix: compute_key_suffix(key),
    }
}

pub fn reveal_api_key(salt_b64: &str, ciphertext_b64: &str) -> Result<String, CryptoError> {
    let nonce = general_purpose::STANDARD
        .decode(salt_b64)
        .map_err(|err| CryptoError::Base64(err.to_string()))?;
    if nonce.len() == LEGACY_VOQUILL_SALT_LEN {
        return Err(CryptoError::LegacyFormat);
    }
    if nonce.len() != XNONCE_LEN {
        return Err(CryptoError::Decryption(
            "stored nonce has unexpected length".to_string(),
        ));
    }
    let ciphertext = general_purpose::STANDARD
        .decode(ciphertext_b64)
        .map_err(|err| CryptoError::Base64(err.to_string()))?;

    let mut last_error = None;
    let candidates = decryption_candidates();

    for secret in candidates {
        let cipher = cipher_for(secret, &nonce);
        match cipher.decrypt(XNonce::from_slice(&nonce), ciphertext.as_ref()) {
            Ok(plaintext) => {
                return String::from_utf8(plaintext)
                    .map_err(|err| CryptoError::InvalidUtf8(err.to_string()));
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }

    Err(CryptoError::Decryption(
        last_error
            .map(|err| err.to_string())
            .unwrap_or_else(|| "all decryption attempts failed".to_string()),
    ))
}

// The secrets a stored row may have been written under, strongest first.
//
// The built-in fallback is offered alone when an explicit secret is configured: every row
// written under an explicit secret used it, so there is no derived variant to migrate from.
// Without one, three derivations can be on disk. The device derivation covers rows written
// on a host with an id. The pre-install derivation covers rows written on a host without
// one, before the per-install secret file existed. The legacy derivation covers rows from
// the version before the device id was part of the hash.
fn decryption_candidates() -> Vec<&'static [u8]> {
    let explicit = option_env!("MAUSVOICE_API_KEY_SECRET").is_some()
        || std::env::var(SECRET_ENV)
            .map(|value| !value.is_empty())
            .unwrap_or(false);
    if explicit {
        return vec![runtime_secret()];
    }
    vec![
        runtime_secret(),
        pre_install_fallback_secret(),
        legacy_fallback_secret(),
    ]
}

#[derive(Debug, PartialEq, Eq)]
pub struct CredentialInspection {
    pub key_full: Option<String>,
    pub status: ApiKeyCredentialStatus,
    pub issue: Option<ApiKeyCredentialIssue>,
}

/// Providers that can legitimately operate against a local or self-hosted
/// server without an API key when their ciphertext decrypts cleanly to empty.
pub fn provider_allows_empty_key(provider: &str) -> bool {
    matches!(provider, "ollama" | "speaches" | "openai-compatible")
}

fn provider_reads_base_url(provider: &str) -> bool {
    matches!(
        provider,
        "ollama" | "speaches" | "openai-compatible" | "azure"
    )
}

fn is_valid_http_endpoint(raw: Option<&str>) -> bool {
    let Some(value) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return false;
    };
    let Ok(parsed) = Url::parse(value) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

/// Inspects a stored provider record and determines whether its credential is
/// genuinely readable and structurally usable under the current mausVoice
/// identity. Never infers usability from row presence or opaque ciphertext.
pub fn inspect_api_key_credential(
    provider: &str,
    salt_b64: &str,
    ciphertext_b64: &str,
    base_url: Option<&str>,
    azure_region: Option<&str>,
) -> CredentialInspection {
    let trimmed_base_url = base_url.map(str::trim).filter(|url| !url.is_empty());
    if provider_reads_base_url(provider)
        && trimmed_base_url.is_some()
        && !is_valid_http_endpoint(trimmed_base_url)
    {
        return CredentialInspection {
            key_full: None,
            status: ApiKeyCredentialStatus::InvalidFormat,
            issue: Some(ApiKeyCredentialIssue::MissingEndpoint),
        };
    }
    if salt_b64.trim().is_empty() && ciphertext_b64.trim().is_empty() {
        return if provider_allows_empty_key(provider) {
            validate_provider_structure(provider, String::new(), base_url, azure_region)
        } else {
            CredentialInspection {
                key_full: None,
                status: ApiKeyCredentialStatus::NeedsReentry,
                issue: Some(ApiKeyCredentialIssue::MissingKey),
            }
        };
    }

    let plaintext = match reveal_api_key(salt_b64, ciphertext_b64) {
        Ok(value) => value,
        Err(CryptoError::LegacyFormat) => {
            return CredentialInspection {
                key_full: None,
                status: ApiKeyCredentialStatus::NeedsReentry,
                issue: Some(ApiKeyCredentialIssue::LegacyEncryption),
            };
        }
        Err(_) => {
            return CredentialInspection {
                key_full: None,
                status: ApiKeyCredentialStatus::NeedsReentry,
                issue: Some(ApiKeyCredentialIssue::DecryptionFailed),
            };
        }
    };

    if plaintext.trim().is_empty() {
        if !provider_allows_empty_key(provider) {
            return CredentialInspection {
                key_full: None,
                status: ApiKeyCredentialStatus::NeedsReentry,
                issue: Some(ApiKeyCredentialIssue::MissingKey),
            };
        }
        return validate_provider_structure(provider, String::new(), base_url, azure_region);
    }

    if plaintext.chars().any(char::is_control) || plaintext.trim() != plaintext {
        return CredentialInspection {
            key_full: None,
            status: ApiKeyCredentialStatus::InvalidFormat,
            issue: Some(ApiKeyCredentialIssue::InvalidKeyFormat),
        };
    }

    validate_provider_structure(provider, plaintext, base_url, azure_region)
}

/// Returns whether the provider metadata in a restored credential is usable.
/// The secret is validated separately, so an archive cannot smuggle an endpoint
/// past the same rules the settings form applies.
pub fn credential_metadata_is_valid(
    provider: &str,
    base_url: Option<&str>,
    azure_region: Option<&str>,
) -> bool {
    let trimmed_base_url = base_url.map(str::trim).filter(|url| !url.is_empty());
    if provider_reads_base_url(provider)
        && trimmed_base_url.is_some()
        && !is_valid_http_endpoint(trimmed_base_url)
    {
        return false;
    }
    validate_provider_structure(provider, String::new(), base_url, azure_region)
        .issue
        .is_none()
}

fn validate_provider_structure(
    provider: &str,
    key: String,
    base_url: Option<&str>,
    azure_region: Option<&str>,
) -> CredentialInspection {
    let trimmed_base_url = base_url.map(str::trim).filter(|url| !url.is_empty());

    if provider == "openai-compatible" && !is_valid_http_endpoint(trimmed_base_url) {
        return CredentialInspection {
            key_full: None,
            status: ApiKeyCredentialStatus::InvalidFormat,
            issue: Some(ApiKeyCredentialIssue::MissingEndpoint),
        };
    }

    if provider == "azure" {
        if let Some(url) = trimmed_base_url {
            if !is_valid_http_endpoint(Some(url)) {
                return CredentialInspection {
                    key_full: None,
                    status: ApiKeyCredentialStatus::InvalidFormat,
                    issue: Some(ApiKeyCredentialIssue::MissingEndpoint),
                };
            }
        } else if azure_region
            .map(str::trim)
            .filter(|region| !region.is_empty())
            .is_none()
        {
            return CredentialInspection {
                key_full: None,
                status: ApiKeyCredentialStatus::InvalidFormat,
                issue: Some(ApiKeyCredentialIssue::MissingRegion),
            };
        }
    }

    CredentialInspection {
        key_full: Some(key),
        status: ApiKeyCredentialStatus::Usable,
        issue: None,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("invalid base64 data: {0}")]
    Base64(String),
    #[error("stored API key is not valid UTF-8: {0}")]
    InvalidUtf8(String),
    #[error("stored API key uses legacy Voquill encryption and must be re-entered")]
    LegacyFormat,
    #[error("failed to decrypt stored API key: {0}")]
    Decryption(String),
}

fn cipher_for(secret: &[u8], nonce: &[u8]) -> XChaCha20Poly1305 {
    let key = derive_key(secret, nonce);
    XChaCha20Poly1305::new_from_slice(&key).expect("XChaCha20-Poly1305 key must be 32 bytes")
}

fn derive_key(secret: &[u8], nonce: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(secret);
    hasher.update(nonce);
    hasher.finalize().into()
}

fn generate_nonce() -> [u8; XNONCE_LEN] {
    let mut nonce = [0u8; XNONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    nonce
}

fn hash_key(secret: &[u8], nonce: &[u8], key: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(secret);
    hasher.update(nonce);
    hasher.update(key);
    hasher.finalize().into()
}

fn compute_key_suffix(key: &str) -> Option<String> {
    let mut chars = key.chars();
    let mut buffer = Vec::new();

    while let Some(ch) = chars.next_back() {
        buffer.push(ch);
        if buffer.len() == 4 {
            break;
        }
    }

    if buffer.is_empty() {
        None
    } else {
        buffer.reverse();
        Some(buffer.into_iter().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_key() {
        let protected = protect_api_key("gsk_super_secret_value");
        let revealed =
            reveal_api_key(&protected.salt_b64, &protected.ciphertext_b64).expect("reveal");
        assert_eq!(revealed, "gsk_super_secret_value");
    }

    #[test]
    fn accepts_a_valid_compatible_endpoint() {
        assert!(credential_metadata_is_valid(
            "openai-compatible",
            Some("https://api.example.com/v1"),
            None,
        ));
    }

    #[test]
    fn checks_a_restored_endpoint_only_for_providers_that_read_it() {
        assert!(!credential_metadata_is_valid(
            "openai-compatible",
            Some("file:///etc/passwd"),
            None,
        ));
        assert!(credential_metadata_is_valid(
            "openai",
            Some("file:///etc/passwd"),
            None,
        ));
        assert!(credential_metadata_is_valid(
            "groq",
            Some("file:///etc/passwd"),
            None,
        ));
    }

    #[test]
    fn ignores_base_url_for_providers_that_do_not_read_it() {
        let key = protect_api_key("gsk_valid_key");
        let inspection = inspect_api_key_credential(
            "groq",
            &key.salt_b64,
            &key.ciphertext_b64,
            Some("file:///etc/passwd"),
            None,
        );

        assert_eq!(inspection.status, ApiKeyCredentialStatus::Usable);
        assert_eq!(inspection.key_full.as_deref(), Some("gsk_valid_key"));
    }

    #[test]
    fn rejects_an_invalid_base_url_for_providers_that_read_it() {
        let empty = protect_api_key("");
        for provider in ["ollama", "speaches"] {
            let inspection = inspect_api_key_credential(
                provider,
                &empty.salt_b64,
                &empty.ciphertext_b64,
                Some("file:///etc/passwd"),
                None,
            );
            assert_eq!(
                inspection.status,
                ApiKeyCredentialStatus::InvalidFormat,
                "{provider}"
            );
            assert_eq!(
                inspection.issue,
                Some(ApiKeyCredentialIssue::MissingEndpoint),
                "{provider}"
            );
        }
    }

    #[test]
    fn rejects_azure_without_a_region_or_endpoint() {
        assert!(!credential_metadata_is_valid("azure", None, None));
        assert!(credential_metadata_is_valid("azure", None, Some("eastus")));
    }

    #[test]
    fn uses_a_fresh_nonce_per_call() {
        let a = protect_api_key("same-key");
        let b = protect_api_key("same-key");
        assert_ne!(a.salt_b64, b.salt_b64);
        assert_ne!(a.ciphertext_b64, b.ciphertext_b64);
    }

    #[test]
    fn rejects_tampered_ciphertext() {
        let protected = protect_api_key("gsk_tamper_target");
        let mut raw = general_purpose::STANDARD
            .decode(&protected.ciphertext_b64)
            .expect("decode");
        raw[0] ^= 0xFF;
        let tampered = general_purpose::STANDARD.encode(raw);
        assert!(reveal_api_key(&protected.salt_b64, &tampered).is_err());
    }

    #[test]
    fn exposes_last_four_as_suffix() {
        let protected = protect_api_key("abcdef1234");
        assert_eq!(protected.key_suffix.as_deref(), Some("1234"));
    }

    #[test]
    fn reveals_credentials_encrypted_with_legacy_fallback() {
        // Simulate a row written before the machine-id fallback existed: encrypt
        // with the legacy label + home + user derivation, then confirm reveal
        // still decrypts it (current secret fails, legacy succeeds).
        let legacy = legacy_fallback_secret();
        let nonce = generate_nonce();
        let cipher = cipher_for(legacy, &nonce);
        let ciphertext = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                b"gsk_legacy_row_value".as_slice(),
            )
            .expect("legacy encrypt");
        let salt_b64 = general_purpose::STANDARD.encode(nonce);
        let ciphertext_b64 = general_purpose::STANDARD.encode(ciphertext);

        let revealed = reveal_api_key(&salt_b64, &ciphertext_b64).expect("legacy row decrypts");
        assert_eq!(revealed, "gsk_legacy_row_value");
    }

    #[test]
    fn classifies_voquill_16_byte_salt_as_legacy_encryption() {
        let voquill_salt = general_purpose::STANDARD.encode([0x42u8; LEGACY_VOQUILL_SALT_LEN]);
        let voquill_ciphertext = general_purpose::STANDARD.encode(b"opaque-xor-bytes");

        let inspection =
            inspect_api_key_credential("groq", &voquill_salt, &voquill_ciphertext, None, None);

        assert_eq!(inspection.key_full, None);
        assert_eq!(inspection.status, ApiKeyCredentialStatus::NeedsReentry);
        assert_eq!(
            inspection.issue,
            Some(ApiKeyCredentialIssue::LegacyEncryption)
        );
    }

    #[test]
    fn classifies_tampered_or_wrong_machine_key_as_decryption_failed() {
        let foreign_nonce = generate_nonce();
        let foreign_cipher = cipher_for(b"some-other-machine-secret", &foreign_nonce);
        let ciphertext = foreign_cipher
            .encrypt(
                XNonce::from_slice(&foreign_nonce),
                b"gsk_unreadable".as_slice(),
            )
            .expect("encrypt");
        let salt_b64 = general_purpose::STANDARD.encode(foreign_nonce);
        let ciphertext_b64 = general_purpose::STANDARD.encode(ciphertext);

        let inspection =
            inspect_api_key_credential("deepgram", &salt_b64, &ciphertext_b64, None, None);

        assert_eq!(inspection.key_full, None);
        assert_eq!(inspection.status, ApiKeyCredentialStatus::NeedsReentry);
        assert_eq!(
            inspection.issue,
            Some(ApiKeyCredentialIssue::DecryptionFailed)
        );
    }

    #[test]
    fn classifies_empty_key_according_to_provider_requirements() {
        let empty = protect_api_key("");

        let groq =
            inspect_api_key_credential("groq", &empty.salt_b64, &empty.ciphertext_b64, None, None);
        assert_eq!(groq.key_full, None);
        assert_eq!(groq.status, ApiKeyCredentialStatus::NeedsReentry);
        assert_eq!(groq.issue, Some(ApiKeyCredentialIssue::MissingKey));

        let ollama = inspect_api_key_credential(
            "ollama",
            &empty.salt_b64,
            &empty.ciphertext_b64,
            Some("http://localhost:11434"),
            None,
        );
        assert_eq!(ollama.key_full.as_deref(), Some(""));
        assert_eq!(ollama.status, ApiKeyCredentialStatus::Usable);
        assert_eq!(ollama.issue, None);

        let openai_compat_missing_url = inspect_api_key_credential(
            "openai-compatible",
            &empty.salt_b64,
            &empty.ciphertext_b64,
            None,
            None,
        );
        assert_eq!(
            openai_compat_missing_url.status,
            ApiKeyCredentialStatus::InvalidFormat
        );
        assert_eq!(
            openai_compat_missing_url.issue,
            Some(ApiKeyCredentialIssue::MissingEndpoint)
        );

        let openai_compat_blank_url = inspect_api_key_credential(
            "openai-compatible",
            &empty.salt_b64,
            &empty.ciphertext_b64,
            Some("   "),
            None,
        );
        assert_eq!(
            openai_compat_blank_url.status,
            ApiKeyCredentialStatus::InvalidFormat
        );
        assert_eq!(
            openai_compat_blank_url.issue,
            Some(ApiKeyCredentialIssue::MissingEndpoint)
        );

        let openai_compat_invalid_url = inspect_api_key_credential(
            "openai-compatible",
            &empty.salt_b64,
            &empty.ciphertext_b64,
            Some("not-a-valid-endpoint"),
            None,
        );
        assert_eq!(
            openai_compat_invalid_url.status,
            ApiKeyCredentialStatus::InvalidFormat
        );
        assert_eq!(
            openai_compat_invalid_url.issue,
            Some(ApiKeyCredentialIssue::MissingEndpoint)
        );

        let openai_compat_valid_url = inspect_api_key_credential(
            "openai-compatible",
            &empty.salt_b64,
            &empty.ciphertext_b64,
            Some("http://localhost:8000/v1"),
            None,
        );
        assert_eq!(
            openai_compat_valid_url.status,
            ApiKeyCredentialStatus::Usable
        );
        assert_eq!(openai_compat_valid_url.issue, None);
    }

    #[test]
    fn rejects_control_characters_and_missing_azure_region() {
        let bad_key = protect_api_key("gsk_line1\nline2");
        let bad = inspect_api_key_credential(
            "groq",
            &bad_key.salt_b64,
            &bad_key.ciphertext_b64,
            None,
            None,
        );
        assert_eq!(bad.key_full, None);
        assert_eq!(bad.status, ApiKeyCredentialStatus::InvalidFormat);
        assert_eq!(bad.issue, Some(ApiKeyCredentialIssue::InvalidKeyFormat));

        let good_azure = protect_api_key("azure_valid_key_1234");
        let missing_region = inspect_api_key_credential(
            "azure",
            &good_azure.salt_b64,
            &good_azure.ciphertext_b64,
            None,
            None,
        );
        assert_eq!(missing_region.status, ApiKeyCredentialStatus::InvalidFormat);
        assert_eq!(
            missing_region.issue,
            Some(ApiKeyCredentialIssue::MissingRegion)
        );

        let valid_azure_speech = inspect_api_key_credential(
            "azure",
            &good_azure.salt_b64,
            &good_azure.ciphertext_b64,
            None,
            Some("eastus"),
        );
        assert_eq!(valid_azure_speech.status, ApiKeyCredentialStatus::Usable);
        assert_eq!(
            valid_azure_speech.key_full.as_deref(),
            Some("azure_valid_key_1234")
        );

        // Azure OpenAI keys provide an HTTPS resource endpoint without a Speech region.
        let valid_azure_openai = inspect_api_key_credential(
            "azure",
            &good_azure.salt_b64,
            &good_azure.ciphertext_b64,
            Some("https://my-resource.openai.azure.com"),
            None,
        );
        assert_eq!(valid_azure_openai.status, ApiKeyCredentialStatus::Usable);
        assert_eq!(
            valid_azure_openai.key_full.as_deref(),
            Some("azure_valid_key_1234")
        );

        let invalid_azure_openai = inspect_api_key_credential(
            "azure",
            &good_azure.salt_b64,
            &good_azure.ciphertext_b64,
            Some("ftp://invalid-endpoint"),
            None,
        );
        assert_eq!(
            invalid_azure_openai.status,
            ApiKeyCredentialStatus::InvalidFormat
        );
        assert_eq!(
            invalid_azure_openai.issue,
            Some(ApiKeyCredentialIssue::MissingEndpoint)
        );
    }

    #[test]
    fn legacy_encrypted_openai_compatible_row_is_still_flagged_for_reentry() {
        // Even though openai-compatible allows an intentionally empty key,
        // an unreadable Voquill-encrypted row means the user had a credential
        // (or legacy ciphertext) that cannot be verified or decrypted.
        let voquill_salt = general_purpose::STANDARD.encode([0x11u8; LEGACY_VOQUILL_SALT_LEN]);
        let voquill_ciphertext = general_purpose::STANDARD.encode(b"encrypted-key");

        let inspection = inspect_api_key_credential(
            "openai-compatible",
            &voquill_salt,
            &voquill_ciphertext,
            Some("https://api.example.com/v1"),
            None,
        );

        assert_eq!(inspection.key_full, None);
        assert_eq!(inspection.status, ApiKeyCredentialStatus::NeedsReentry);
        assert_eq!(
            inspection.issue,
            Some(ApiKeyCredentialIssue::LegacyEncryption)
        );
    }

    #[test]
    fn rejects_endpoint_urls_with_embedded_credentials() {
        let empty = protect_api_key("");
        for endpoint in [
            "http://user:pass@localhost:8000/v1",
            "http://user@localhost:8000/v1",
            "https://:secret@api.example.com/v1",
        ] {
            let inspection = inspect_api_key_credential(
                "openai-compatible",
                &empty.salt_b64,
                &empty.ciphertext_b64,
                Some(endpoint),
                None,
            );
            assert_eq!(inspection.key_full, None);
            assert_eq!(inspection.status, ApiKeyCredentialStatus::InvalidFormat);
            assert_eq!(
                inspection.issue,
                Some(ApiKeyCredentialIssue::MissingEndpoint)
            );
        }

        let good_azure = protect_api_key("azure_valid_key_1234");
        let azure_with_userinfo = inspect_api_key_credential(
            "azure",
            &good_azure.salt_b64,
            &good_azure.ciphertext_b64,
            Some("https://user:pass@my-resource.openai.azure.com"),
            None,
        );
        assert_eq!(azure_with_userinfo.key_full, None);
        assert_eq!(
            azure_with_userinfo.status,
            ApiKeyCredentialStatus::InvalidFormat
        );
        assert_eq!(
            azure_with_userinfo.issue,
            Some(ApiKeyCredentialIssue::MissingEndpoint)
        );
    }

    // The per-install secret is what keeps a no-device-id host from deriving its fallback
    // key from the user profile alone. Created once, reused afterwards, private on disk.
    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "maus-fallback-{label}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn creates_the_install_secret_once_and_reuses_it() {
        let dir = temp_dir("reuse");
        let first = persisted_fallback_secret(&dir).expect("create");
        let second = persisted_fallback_secret(&dir).expect("reuse");
        assert_eq!(first.len(), FALLBACK_SECRET_LEN);
        assert_eq!(first, second, "a second read must not mint a new secret");
        let on_disk = std::fs::read(dir.join(FALLBACK_SECRET_FILE)).expect("read");
        assert_eq!(on_disk, first);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gives_each_install_a_different_secret() {
        let one = temp_dir("one");
        let two = temp_dir("two");
        let first = persisted_fallback_secret(&one).expect("first");
        let second = persisted_fallback_secret(&two).expect("second");
        assert_ne!(first, second, "the secret must be per install");
        let _ = std::fs::remove_dir_all(&one);
        let _ = std::fs::remove_dir_all(&two);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_install_secret_private_to_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("mode");
        persisted_fallback_secret(&dir).expect("create");
        let mode = std::fs::metadata(dir.join(FALLBACK_SECRET_FILE))
            .expect("stat")
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "group and other must not read the secret");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn falls_back_when_the_secret_file_cannot_be_written() {
        // A path under a regular file cannot be created, so the derivation has to stand
        // without the install secret rather than panic on the startup path.
        let file = temp_dir("blocked");
        std::fs::create_dir_all(file.parent().expect("parent")).expect("parent dir");
        std::fs::write(&file, b"not a directory").expect("write file");
        assert!(persisted_fallback_secret(&file).is_err());
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn the_fallback_derivation_changes_with_the_install_secret() {
        let without = derive_device_fallback_secret(None, None);
        let with = derive_device_fallback_secret(None, Some(&[7u8; FALLBACK_SECRET_LEN]));
        assert_ne!(without, with);
        assert_eq!(without, derive_device_fallback_secret(None, None), "stable");
    }
}
