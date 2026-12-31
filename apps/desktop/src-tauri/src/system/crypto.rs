use base64::{engine::general_purpose, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
#[cfg(all(test, unix))]
use std::sync::Mutex;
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
static INSTALL_ONLY_FALLBACK_SECRET: OnceLock<Vec<u8>> = OnceLock::new();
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
/// A new secret is written under a temporary name and only linked into place once every
/// byte is on disk, so the final name never holds a partial file. A create that loses the
/// race re-reads the winner's file, and both processes then use those same bytes.
fn persisted_fallback_secret(dir: &Path) -> std::io::Result<Vec<u8>> {
    let path = dir.join(FALLBACK_SECRET_FILE);
    if let Some(secret) = reuse_published_fallback_secret(dir, &path)? {
        return Ok(secret);
    }
    std::fs::create_dir_all(dir)?;
    let mut secret = vec![0u8; FALLBACK_SECRET_LEN];
    OsRng.fill_bytes(&mut secret);
    publish_fallback_secret(dir, &path, &secret)?;
    read_fallback_secret(&path)?.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("{FALLBACK_SECRET_FILE} is missing right after it was written"),
        )
    })
}

/// Take the secret a previous run already published, and flush its directory entry again.
///
/// The file can be here from a run whose link succeeded and whose directory flush failed,
/// which is reported as an error and retried on the next start. Returning the bytes
/// without the flush would accept a secret whose name is not durable, so a retry that
/// finds the file makes the flush the first attempt could not.
fn reuse_published_fallback_secret(dir: &Path, path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    let Some(secret) = read_fallback_secret(path)? else {
        return Ok(None);
    };
    sync_fallback_secret_dir(dir)?;
    Ok(Some(secret))
}

/// Read the secret file, accepting only the exact length.
///
/// `Ok(None)` means no file yet. Any other length is an error rather than a shorter
/// secret: a truncated file is a failed write, and deriving a key from those bytes would
/// produce rows no other run can decrypt.
fn read_fallback_secret(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) if bytes.len() == FALLBACK_SECRET_LEN => Ok(Some(bytes)),
        Ok(bytes) => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "{FALLBACK_SECRET_FILE} holds {} bytes, expected {FALLBACK_SECRET_LEN}",
                bytes.len()
            ),
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Write the secret to a temporary file, sync it, then give it the final name.
///
/// `hard_link` is the publish step because it never replaces an existing file, so two
/// processes starting together keep one secret. A filesystem without hard links falls back
/// to a rename, and the caller re-reads the file afterwards, which settles any disagreement.
fn publish_fallback_secret(dir: &Path, path: &Path, secret: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut nonce = [0u8; 8];
    OsRng.fill_bytes(&mut nonce);
    let temp = dir.join(format!(
        "{FALLBACK_SECRET_FILE}.{}-{}.tmp",
        std::process::id(),
        general_purpose::URL_SAFE_NO_PAD.encode(nonce)
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let published = (|| {
        let mut file = options.open(&temp)?;
        file.write_all(secret)?;
        file.sync_all()?;
        drop(file);
        match std::fs::hard_link(&temp, path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            Err(error) => {
                log::warn!(
                    "could not link {FALLBACK_SECRET_FILE} into place ({error}); renaming instead"
                );
                std::fs::rename(&temp, path)
            }
        }?;
        // The bytes are on disk, but the name that points at them is not until the
        // directory is flushed. A crash in between leaves rows encrypted under a secret
        // nothing can find, so a failure here is reported rather than settled for: the
        // caller must not write a row it cannot promise to read back.
        sync_fallback_secret_dir(dir)
    })();
    let _ = std::fs::remove_file(&temp);
    published
}

/// Flush the directory that holds the secret file, and record that it happened.
///
/// Only Unix lets a process open a directory and sync it. Windows reports the publish as
/// successful without the flush rather than failing a write it cannot make durable.
#[cfg(unix)]
fn sync_fallback_secret_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::File::open(dir)?.sync_all()?;
    #[cfg(test)]
    record_synced_dir(dir);
    Ok(())
}

/// Record each directory this process flushed, so a test can prove the flush came from
/// its own call rather than from another test that ran first.
#[cfg(all(test, unix))]
fn record_synced_dir(dir: &Path) {
    synced_dirs()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .push(dir.to_path_buf());
}

#[cfg(all(test, unix))]
fn synced_dirs() -> &'static Mutex<Vec<PathBuf>> {
    static DIRS: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();
    DIRS.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(not(unix))]
fn sync_fallback_secret_dir(_dir: &Path) -> std::io::Result<()> {
    Ok(())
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

/// The derivation a host used while it exposed no device id and kept a per-install secret.
///
/// A device id that starts answering between runs moves the runtime derivation to
/// machine + install, so a row written under the install secret alone would stop opening.
/// Offering that derivation as its own candidate keeps such a row readable. It reads the
/// file without creating it: a row written under this derivation means the file existed,
/// and a decrypt path must not mint a secret no row was written under.
fn install_only_fallback_secret() -> Option<&'static [u8]> {
    if let Some(secret) = INSTALL_ONLY_FALLBACK_SECRET.get() {
        return Some(secret.as_slice());
    }
    let dir = FALLBACK_SECRET_DIR.get()?;
    let install = match read_fallback_secret(&dir.join(FALLBACK_SECRET_FILE)) {
        Ok(Some(secret)) => secret,
        Ok(None) => return None,
        Err(error) => {
            log::warn!("could not read the per-install fallback secret for decryption: {error}");
            return None;
        }
    };
    Some(
        INSTALL_ONLY_FALLBACK_SECRET
            .get_or_init(|| derive_device_fallback_secret(None, Some(&install)))
            .as_slice(),
    )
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
pub fn runtime_secret() -> Result<&'static [u8], CryptoError> {
    if let Some(secret) = RUNTIME_SECRET.get() {
        return Ok(secret.as_slice());
    }
    let derived = derive_runtime_secret()?;
    Ok(RUNTIME_SECRET.get_or_init(|| derived).as_slice())
}

/// Derive the secret stored credentials are protected under.
///
/// The result is cached by the caller only once it is complete. A fallback that needs the
/// per-install secret is not cached while that file cannot be read, because the cached
/// value would differ from the one a later run reads and every row written meanwhile would
/// be undecryptable.
fn derive_runtime_secret() -> Result<Vec<u8>, CryptoError> {
    if let Some(value) = build_time_secret() {
        return Ok(value.as_bytes().to_vec());
    }
    match std::env::var(SECRET_ENV) {
        Ok(value) if !value.is_empty() => Ok(value.into_bytes()),
        _ => {
            LOGGED_FALLBACK.get_or_init(|| {
                log::warn!(
                    "{SECRET_ENV} not set; using a per-machine fallback secret. Set this \
                     at build time to protect stored API keys at rest."
                );
            });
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
                Some(install_secret_for_runtime()?)
            };
            Ok(derive_device_fallback_secret(machine, install.as_deref()))
        }
    }
}

/// The per-install secret for a host with no device id.
///
/// A read failure is an error, not a quieter derivation, so the next attempt retries
/// instead of settling for the profile-only secret this build no longer writes.
fn install_secret_for_runtime() -> Result<Vec<u8>, CryptoError> {
    let dir = require_fallback_secret_dir(FALLBACK_SECRET_DIR.get().map(PathBuf::as_path))?;
    persisted_fallback_secret(dir).map_err(|error| {
        log::warn!("could not read the per-install fallback secret: {error}");
        CryptoError::SecretUnavailable(error.to_string())
    })
}

/// The directory the per-install secret lives in, or the reason there is none.
///
/// Setup points this at the app config directory. When that failed, the only derivation
/// left is the user profile, which is the same value on every machine that shares a user
/// name, so a copied database would open elsewhere. A write therefore fails here rather
/// than settling for it. Reads are unaffected: `decryption_secrets` still offers the older
/// derivations, so a row written under the profile-only secret is still readable.
fn require_fallback_secret_dir(dir: Option<&Path>) -> Result<&Path, CryptoError> {
    dir.ok_or_else(|| {
        log::warn!("no directory for the per-install fallback secret; refusing to write");
        CryptoError::SecretUnavailable(
            "no directory for the per-install fallback secret".to_string(),
        )
    })
}

pub fn protect_api_key(key: &str) -> Result<ProtectedApiKey, CryptoError> {
    let secret = runtime_secret()?;
    let nonce = generate_nonce();
    let cipher = cipher_for(secret, &nonce);
    let ciphertext = cipher
        .encrypt(XNonce::from_slice(&nonce), key.as_bytes())
        .expect("XChaCha20-Poly1305 encryption failed");

    Ok(ProtectedApiKey {
        salt_b64: general_purpose::STANDARD.encode(nonce),
        hash_b64: general_purpose::STANDARD.encode(hash_key(secret, &nonce, key.as_bytes())),
        ciphertext_b64: general_purpose::STANDARD.encode(ciphertext),
        key_suffix: compute_key_suffix(key),
    })
}

/// Protect a credential for storage, keeping a keyless provider keyless.
///
/// An empty key for a provider that runs without one is stored as the empty
/// representation `inspect_api_key_credential` already accepts. Encrypting the empty
/// string instead would tie the row to the per-install secret, and on a host that cannot
/// store that file a provider the person configured for a local server would refuse to
/// save for no reason of theirs.
pub fn protect_api_key_for_provider(
    provider: &str,
    key: &str,
) -> Result<ProtectedApiKey, CryptoError> {
    if key.is_empty() && provider_allows_empty_key(provider) {
        return Ok(ProtectedApiKey {
            salt_b64: String::new(),
            hash_b64: String::new(),
            ciphertext_b64: String::new(),
            key_suffix: None,
        });
    }
    protect_api_key(key)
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

    decrypt_with_candidates(decryption_candidates(), &nonce, ciphertext.as_ref())
}

/// The secrets to try, and the storage error that kept one of them out.
struct DecryptionCandidates {
    secrets: Vec<&'static [u8]>,
    storage_error: Option<CryptoError>,
}

fn decrypt_with_candidates(
    candidates: DecryptionCandidates,
    nonce: &[u8],
    ciphertext: &[u8],
) -> Result<String, CryptoError> {
    let mut last_error = None;
    for secret in candidates.secrets {
        let cipher = cipher_for(secret, nonce);
        match cipher.decrypt(XNonce::from_slice(nonce), ciphertext) {
            Ok(plaintext) => {
                return String::from_utf8(plaintext)
                    .map_err(|err| CryptoError::InvalidUtf8(err.to_string()));
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }
    // A row from before the per-install secret existed opens without it, so the storage
    // error is reported only when no derivation could read the row.
    if let Some(error) = candidates.storage_error {
        return Err(error);
    }
    Err(CryptoError::Decryption(
        last_error
            .map(|err| err.to_string())
            .unwrap_or_else(|| "all decryption attempts failed".to_string()),
    ))
}

// The build-time value counts only when it is non-empty. A build that sets
// MAUSVOICE_API_KEY_SECRET="" has no secret, and the derivation already falls through to
// the device fallback in that case. Reading the presence alone made decryption treat the
// empty value as explicit while encryption did not, so rows written before the per-install
// file existed were never offered their own derivation.
fn build_time_secret() -> Option<&'static str> {
    option_env!("MAUSVOICE_API_KEY_SECRET").filter(|value| !value.is_empty())
}

// Whether a configured secret exists, by the same rule for encryption and decryption.
fn explicit_secret_is_set(build_time: Option<&str>, runtime_env: Option<&str>) -> bool {
    build_time.is_some_and(|value| !value.is_empty())
        || runtime_env.is_some_and(|value| !value.is_empty())
}

// The secrets a stored row may have been written under, strongest first.
//
// The built-in fallback is offered alone when an explicit secret is configured: every row
// written under an explicit secret used it, so there is no derived variant to migrate from.
// Without one, three derivations can be on disk. The device derivation covers rows written
// on a host with an id. The pre-install derivation covers rows written on a host without
// one, before the per-install secret file existed. The legacy derivation covers rows from
// the version before the device id was part of the hash.
fn decryption_candidates() -> DecryptionCandidates {
    let explicit = explicit_secret_is_set(
        build_time_secret(),
        std::env::var(SECRET_ENV).ok().as_deref(),
    );
    decryption_secrets(runtime_secret(), install_only_fallback_secret(), explicit)
}

fn decryption_secrets(
    runtime: Result<&'static [u8], CryptoError>,
    install_only: Option<&'static [u8]>,
    explicit: bool,
) -> DecryptionCandidates {
    // Every row written under an explicit secret used it, so an unreadable runtime
    // secret leaves nothing else to try there.
    if explicit {
        return match runtime {
            Ok(secret) => DecryptionCandidates {
                secrets: vec![secret],
                storage_error: None,
            },
            Err(error) => DecryptionCandidates {
                secrets: Vec::new(),
                storage_error: Some(error),
            },
        };
    }
    // A runtime secret this host cannot store must not stop an older derivation from
    // opening the row. Those rows predate the per-install file, and refusing to read
    // them would report a valid credential as one that needs re-entry.
    let mut secrets = Vec::new();
    let mut storage_error = None;
    match runtime {
        Ok(secret) => secrets.push(secret),
        Err(error) => storage_error = Some(error),
    }
    // A device id that appeared between runs moves the runtime derivation, so a row
    // written under the install secret alone needs its own candidate. A host whose id
    // disappeared has the opposite gap and nothing can fill it, because the id is the
    // material the row was written under and it is no longer readable here.
    if let Some(secret) = install_only {
        if !secrets.contains(&secret) {
            secrets.push(secret);
        }
    }
    secrets.push(pre_install_fallback_secret());
    secrets.push(legacy_fallback_secret());
    DecryptionCandidates {
        secrets,
        storage_error,
    }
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
    matches!(
        provider,
        "ollama" | "speaches" | "openai-compatible" | "custom-websocket"
    )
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
    #[error("the API key secret is unavailable: {0}")]
    SecretUnavailable(String),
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
        let protected = protect_for_test("gsk_super_secret_value").expect("protect");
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
        let key = protect_for_test("gsk_valid_key").expect("protect");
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
        let empty = protect_for_test("").expect("protect");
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
        let a = protect_for_test("same-key").expect("protect");
        let b = protect_for_test("same-key").expect("protect");
        assert_ne!(a.salt_b64, b.salt_b64);
        assert_ne!(a.ciphertext_b64, b.ciphertext_b64);
    }

    #[test]
    fn rejects_tampered_ciphertext() {
        let protected = protect_for_test("gsk_tamper_target").expect("protect");
        let mut raw = general_purpose::STANDARD
            .decode(&protected.ciphertext_b64)
            .expect("decode");
        raw[0] ^= 0xFF;
        let tampered = general_purpose::STANDARD.encode(raw);
        assert!(reveal_api_key(&protected.salt_b64, &tampered).is_err());
    }

    #[test]
    fn exposes_last_four_as_suffix() {
        let protected = protect_for_test("abcdef1234").expect("protect");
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
    fn opens_a_pre_install_row_when_the_secret_file_cannot_be_stored() {
        let nonce = generate_nonce();
        let cipher = cipher_for(pre_install_fallback_secret(), &nonce);
        let ciphertext = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                b"gsk_pre_install_row".as_slice(),
            )
            .expect("encrypt");
        let candidates = decryption_secrets(
            Err(CryptoError::SecretUnavailable("no config dir".to_string())),
            None,
            false,
        );

        let revealed =
            decrypt_with_candidates(candidates, &nonce, ciphertext.as_slice()).expect("decrypt");

        assert_eq!(revealed, "gsk_pre_install_row");
    }

    #[test]
    fn reports_the_storage_error_when_no_derivation_opens_the_row() {
        let nonce = generate_nonce();
        let cipher = cipher_for(b"a secret no derivation holds", &nonce);
        let ciphertext = cipher
            .encrypt(XNonce::from_slice(&nonce), b"gsk_unknown".as_slice())
            .expect("encrypt");
        let candidates = decryption_secrets(
            Err(CryptoError::SecretUnavailable("no config dir".to_string())),
            None,
            false,
        );

        let error = decrypt_with_candidates(candidates, &nonce, ciphertext.as_slice())
            .expect_err("nothing can read the row");

        assert!(matches!(error, CryptoError::SecretUnavailable(_)));
    }

    #[test]
    fn treats_an_empty_build_time_secret_as_absent() {
        assert!(!explicit_secret_is_set(Some(""), None));
        assert!(!explicit_secret_is_set(None, Some("")));
        assert!(!explicit_secret_is_set(None, None));
        assert!(explicit_secret_is_set(Some("build-time"), None));
        assert!(explicit_secret_is_set(None, Some("runtime")));
    }

    #[test]
    fn keeps_an_explicit_secret_fail_closed() {
        let candidates = decryption_secrets(
            Err(CryptoError::SecretUnavailable("no config dir".to_string())),
            None,
            true,
        );

        assert!(candidates.secrets.is_empty());
        assert!(candidates.storage_error.is_some());
    }

    #[test]
    fn stores_no_ciphertext_for_an_empty_key_on_a_keyless_provider() {
        let protected = protect_api_key_for_provider("ollama", "").expect("protect");

        assert!(protected.salt_b64.is_empty());
        assert!(protected.hash_b64.is_empty());
        assert!(protected.ciphertext_b64.is_empty());
        assert_eq!(protected.key_suffix, None);
        let inspection = inspect_api_key_credential(
            "ollama",
            &protected.salt_b64,
            &protected.ciphertext_b64,
            None,
            None,
        );
        assert_eq!(inspection.status, ApiKeyCredentialStatus::Usable);
    }

    #[test]
    fn still_encrypts_an_empty_key_for_a_provider_that_requires_one() {
        ensure_fallback_secret_dir();
        let protected = protect_api_key_for_provider("openai", "").expect("protect");

        assert!(!protected.ciphertext_b64.is_empty());
        assert!(!protected.salt_b64.is_empty());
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
        let empty = protect_for_test("").expect("protect");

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
        let bad_key = protect_for_test("gsk_line1\nline2").expect("protect");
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

        let good_azure = protect_for_test("azure_valid_key_1234").expect("protect");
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
        let empty = protect_for_test("").expect("protect");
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

        let good_azure = protect_for_test("azure_valid_key_1234").expect("protect");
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

    // A host with no device id derives its fallback key from the per-install secret kept
    // in this directory, so `protect_api_key` fails without one. One fixture per process,
    // reused, because `init_fallback_secret_dir` keeps the first value installed and a
    // test must not depend on another test having installed it first.
    fn ensure_fallback_secret_dir() -> &'static Path {
        static DIR: OnceLock<PathBuf> = OnceLock::new();
        DIR.get_or_init(|| {
            let dir =
                std::env::temp_dir().join(format!("maus-fallback-fixture-{}", std::process::id()));
            let _ = std::fs::create_dir_all(&dir);
            init_fallback_secret_dir(dir);
            FALLBACK_SECRET_DIR
                .get()
                .cloned()
                .expect("the fallback secret directory is installed")
        })
        .as_path()
    }

    fn protect_for_test(key: &str) -> Result<ProtectedApiKey, CryptoError> {
        ensure_fallback_secret_dir();
        protect_api_key(key)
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
    fn rejects_a_secret_file_of_the_wrong_length() {
        let dir = temp_dir("wrong-length");
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join(FALLBACK_SECRET_FILE);
        // A truncated write is not a shorter secret: deriving from it would produce
        // rows no other run can decrypt.
        std::fs::write(&path, [7u8; FALLBACK_SECRET_LEN - 1]).expect("write short");
        assert!(persisted_fallback_secret(&dir).is_err());
        std::fs::write(&path, [7u8; FALLBACK_SECRET_LEN + 1]).expect("write long");
        assert!(persisted_fallback_secret(&dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn publishes_the_secret_without_leaving_a_temporary_file() {
        let dir = temp_dir("publish");
        persisted_fallback_secret(&dir).expect("create");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name != FALLBACK_SECRET_FILE)
            .collect();
        assert!(
            leftovers.is_empty(),
            "temporary files left behind: {leftovers:?}"
        );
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

    #[test]
    fn flushes_the_directory_entry_when_a_published_secret_is_reused() {
        // The file is here from a run whose link worked and whose flush failed, which is
        // an error and a retry on the next start. The retry must make the flush, so a
        // directory that cannot be opened turns the reuse into an error rather than a
        // secret accepted without the flush.
        let dir = temp_dir("reuse");
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join(FALLBACK_SECRET_FILE);
        std::fs::write(&path, [3u8; FALLBACK_SECRET_LEN]).expect("write");
        let reused = reuse_published_fallback_secret(&dir, &path).expect("reuse");
        assert_eq!(reused, Some(vec![3u8; FALLBACK_SECRET_LEN]));
        #[cfg(unix)]
        assert!(
            reuse_published_fallback_secret(&dir.join("absent"), &path).is_err(),
            "a retry that cannot flush the directory reports the failure"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_to_derive_a_key_without_a_fallback_directory() {
        // Setup could not name a directory. The profile-only derivation is the same value
        // on every machine that shares a user name, so a write fails rather than settling
        // for a key that a copied database carries with it.
        assert!(require_fallback_secret_dir(None).is_err());
        let dir = temp_dir("require");
        std::fs::create_dir_all(&dir).expect("dir");
        assert_eq!(
            require_fallback_secret_dir(Some(&dir)).expect("dir"),
            dir.as_path()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn flushes_the_directory_entry_after_publishing() {
        let dir = temp_dir("sync");
        persisted_fallback_secret(&dir).expect("create");
        #[cfg(unix)]
        assert!(
            synced_dirs()
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .contains(&dir),
            "a Unix host flushes the entry of the directory it published into"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opens_a_row_written_under_the_install_secret_alone() {
        // A host with no device id wrote this row. The device id now answers, so the
        // runtime derivation is machine + install and only the install-only candidate
        // still matches the row.
        let install = [9u8; FALLBACK_SECRET_LEN];
        let install_only: &'static [u8] =
            Box::leak(derive_device_fallback_secret(None, Some(&install)).into_boxed_slice());
        let nonce = generate_nonce();
        let ciphertext = cipher_for(install_only, &nonce)
            .encrypt(
                XNonce::from_slice(&nonce),
                b"gsk_install_only_row".as_slice(),
            )
            .expect("encrypt");
        let candidates =
            decryption_secrets(Ok(b"a different runtime secret"), Some(install_only), false);

        let revealed = decrypt_with_candidates(candidates, &nonce, ciphertext.as_slice())
            .expect("the install-only row opens");

        assert_eq!(revealed, "gsk_install_only_row");
    }

    #[test]
    fn the_wired_candidates_offer_the_install_only_derivation() {
        // The unit test above proves the candidate opens a row. This one proves the
        // decrypt path is wired to it, which a missing argument in `decryption_candidates`
        // would break without any other test noticing.
        // The installed directory, not one of this test's own: `init_fallback_secret_dir`
        // keeps the first value installed for the whole process, so a test that names its
        // own directory only reads it when nothing ran before it. Reading the secret from
        // the directory `decryption_candidates` actually uses is what makes the assertion
        // hold whatever order the tests run in.
        let dir = ensure_fallback_secret_dir().to_path_buf();
        let install = persisted_fallback_secret(&dir).expect("create");
        let expected = derive_device_fallback_secret(None, Some(&install));

        let candidates = decryption_candidates();

        // An explicit secret is the only candidate by design, so the install-only
        // derivation is not offered and the assertion below would fail on a host
        // that sets one. This test runs in both configurations.
        let explicit = explicit_secret_is_set(
            build_time_secret(),
            std::env::var(SECRET_ENV).ok().as_deref(),
        );
        if explicit {
            let runtime = runtime_secret().expect("the explicit secret is readable");
            assert_eq!(
                candidates.secrets,
                vec![runtime],
                "an explicit secret is the only candidate the decrypt path offers"
            );
            return;
        }

        assert!(
            candidates.secrets.contains(&expected.as_slice()),
            "the decrypt path must offer the install-only derivation"
        );
    }

    #[test]
    fn offers_the_install_only_candidate_once() {
        let install_only: &'static [u8] = Box::leak(
            derive_device_fallback_secret(None, Some(&[9u8; FALLBACK_SECRET_LEN]))
                .into_boxed_slice(),
        );
        let candidates = decryption_secrets(Ok(install_only), Some(install_only), false);

        assert_eq!(
            candidates
                .secrets
                .iter()
                .filter(|secret| **secret == install_only)
                .count(),
            1
        );
    }
}
