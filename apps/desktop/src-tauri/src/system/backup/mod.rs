//! Portable, encrypted profile backup and restore.
//!
//! The archive is a ZIP payload (manifest, SQLite snapshot, frontend state,
//! recordings, managed assets, optional models, portable credentials) wrapped
//! in an age passphrase-encrypted stream. age protects the whole payload,
//! including entry names and the manifest, and supplies scrypt password
//! derivation rather than a home-grown KDF.
//!
//! The format is deliberately independent of Rust structs, Tauri paths and the
//! desktop filesystem layout so a future Android build can read the same file.

pub mod archive;
pub mod create;
pub mod restore;

pub use restore::recover_interrupted_restore;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::system::crypto::{credential_metadata_is_valid, provider_allows_empty_key};

pub const BACKUP_FORMAT: &str = "mausvoice-backup";
pub const BACKUP_FORMAT_VERSION: u32 = 1;
pub const BACKUP_MIN_RESTORE_VERSION: u32 = 1;
pub const BACKUP_EXTENSION: &str = "mvbackup";

pub const MANIFEST_ENTRY: &str = "manifest.json";
pub const DATABASE_ENTRY: &str = "database/profile.sqlite";
pub const FRONTEND_STATE_ENTRY: &str = "frontend/local-state.json";
pub const FRONTEND_STORAGE_ENTRY: &str = "frontend/application-storage.json";
pub const CREDENTIALS_ENTRY: &str = "credentials/portable-credentials.json";
pub const RECORDINGS_PREFIX: &str = "media/recordings/";
pub const ASSETS_PREFIX: &str = "assets/storage/";
pub const MODELS_PREFIX: &str = "models/";

pub const MAX_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_FRONTEND_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_ARCHIVE_ENTRIES: usize = 100_000;
pub const MAX_UNCOMPRESSED_BYTES: u64 = 20 * 1024 * 1024 * 1024;
pub const MAX_ARCHIVE_BYTES: u64 = MAX_UNCOMPRESSED_BYTES + 512 * 1024 * 1024;
pub const MAX_SINGLE_ENTRY_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_CHARS: usize = 1024;

const BACKUP_WORK_DIR: &str = "backup-work";

pub const EVT_BACKUP_PROGRESS: &str = "backup-progress";
pub const EVT_BACKUP_RESTORED: &str = "backup-restored";

#[derive(Debug, thiserror::Error)]
pub enum BackupError {
    #[error("{0}")]
    InvalidInput(String),
    #[error("{0}")]
    Io(String),
    #[error("The password is incorrect, or the archive is damaged.")]
    WrongPassword,
    #[error("{0}")]
    Unsupported(String),
    #[error("The backup was cancelled.")]
    Cancelled,
    #[error("{0}")]
    Busy(String),
}

impl From<std::io::Error> for BackupError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

pub type BackupResult<T> = Result<T, BackupError>;

pub fn io_context(context: &str, error: impl std::fmt::Display) -> BackupError {
    BackupError::Io(format!("{context}: {error}"))
}

/// Publish `temp` at `destination`. An approved overwrite replaces the
/// destination atomically. Otherwise the file is linked into place, which
/// fails instead of replacing a file that appeared after validation.
pub fn publish_file(
    temp: &Path,
    destination: &Path,
    replace_existing: bool,
    context: &str,
) -> BackupResult<()> {
    if replace_existing {
        sync_file(temp, context)?;
        let result = replace_file(temp, destination, context);
        if result.is_ok() {
            sync_parent_dir(destination)?;
        }
        return result;
    }
    sync_file(temp, context)?;
    let source = platform_path(temp);
    let target = platform_path(destination);
    match std::fs::hard_link(&source, &target) {
        Ok(()) => {
            let _ = std::fs::remove_file(temp);
            sync_parent_dir(destination)?;
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = std::fs::remove_file(temp);
            Err(BackupError::InvalidInput(
                "A backup appeared at that path while it was being created. Choose another name so the existing file is not replaced."
                    .to_string(),
            ))
        }
        Err(_) if !destination.exists() => copy_to_new_file(&source, &target, temp, context),
        Err(error) => {
            let _ = std::fs::remove_file(temp);
            Err(io_context(context, error))
        }
    }
}

fn sync_file(path: &Path, context: &str) -> BackupResult<()> {
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(path)
        .map_err(|error| io_context("Could not reopen the completed backup", error))?;
    file.sync_all().map_err(|error| {
        let _ = std::fs::remove_file(path);
        io_context(context, error)
    })
}

fn copy_to_new_file(source: &Path, target: &Path, temp: &Path, context: &str) -> BackupResult<()> {
    let parent = target
        .parent()
        .ok_or_else(|| BackupError::Io("The published file has no parent folder.".to_string()))?;
    let name = target
        .file_name()
        .ok_or_else(|| BackupError::Io("The published file has no name.".to_string()))?;
    let mut staged_name = std::ffi::OsString::from(".");
    staged_name.push(name);
    staged_name.push(format!(".tmp-{}", std::process::id()));
    let staged = parent.join(staged_name);
    let result = (|| {
        let mut source = std::fs::File::open(source)?;
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)?;
        std::io::copy(&mut source, &mut output)?;
        output.sync_all()?;
        drop(output);
        rename_noreplace(&staged, target)
    })();
    match result {
        Ok(()) => {
            let _ = std::fs::remove_file(temp);
            sync_parent_dir(target)?;
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::remove_file(&staged);
            let _ = std::fs::remove_file(temp);
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(BackupError::InvalidInput(
                    "A backup appeared at that path while it was being created. Choose another name so the existing file is not replaced."
                        .to_string(),
                ));
            }
            Err(io_context(context, error))
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn c_path(path: &Path) -> std::io::Result<std::ffi::CString> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has a NUL"))
}

#[cfg(target_os = "linux")]
fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    let from = c_path(from)?;
    let to = c_path(to)?;
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    let from = c_path(from)?;
    let to = c_path(to)?;
    let result = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(all(unix, not(target_os = "linux"), not(target_os = "macos")))]
fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::hard_link(from, to)?;
    std::fs::remove_file(from)
}

#[cfg(target_os = "windows")]
fn rename_noreplace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let from = wide(&platform_path(from));
    let to = wide(&platform_path(to));
    let result = unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    result.map_err(|error| std::io::Error::other(error.to_string()))
}

/// Replace `destination` with `temp` in one step where the platform allows it.
/// On Windows a plain rename cannot overwrite, and moving the old file aside
/// first leaves the destination missing if the process stops in between.
pub fn replace_file(temp: &Path, destination: &Path, context: &str) -> BackupResult<()> {
    #[cfg(not(target_os = "windows"))]
    {
        std::fs::rename(temp, destination).map_err(|error| {
            let _ = std::fs::remove_file(temp);
            io_context(context, error)
        })
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        let wide = |path: &std::path::Path| {
            path.as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect::<Vec<u16>>()
        };
        let source = wide(&platform_path(temp));
        let target = wide(&platform_path(destination));
        let result = unsafe {
            MoveFileExW(
                PCWSTR(source.as_ptr()),
                PCWSTR(target.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        result.map_err(|error| {
            let _ = std::fs::remove_file(temp);
            io_context(context, std::io::Error::other(error.to_string()))
        })
    }
}

#[cfg(not(target_os = "windows"))]
fn platform_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(target_os = "windows")]
fn platform_path(path: &Path) -> PathBuf {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    if !path.is_absolute() {
        return path.to_path_buf();
    }
    let raw = path.as_os_str().encode_wide().collect::<Vec<u16>>();
    if raw.starts_with(&[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16]) {
        return path.to_path_buf();
    }
    let mut prefixed = Vec::with_capacity(raw.len() + 8);
    if raw.starts_with(&[b'\\' as u16, b'\\' as u16]) {
        prefixed.extend("\\\\?\\UNC\\".encode_utf16());
        prefixed.extend(&raw[2..]);
    } else {
        prefixed.extend("\\\\?\\".encode_utf16());
        prefixed.extend(raw);
    }
    PathBuf::from(std::ffi::OsString::from_wide(&prefixed))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IncludedCategories {
    pub database: bool,
    pub frontend: bool,
    pub recordings: bool,
    pub assets: bool,
    pub models: bool,
    pub credentials: bool,
}

macro_rules! backup_count_struct {
    ($(#[$meta:meta])* $name:ident) => {
        $(#[$meta])*
        pub struct $name {
            pub transcriptions: i64,
            pub recordings: i64,
            pub missing_recordings: i64,
            pub dictionary_terms: i64,
            pub tones: i64,
            pub api_keys: i64,
            pub conversations: i64,
            pub chat_messages: i64,
            pub paired_devices: i64,
            pub app_targets: i64,
            pub hotkeys: i64,
            pub daily_activity_days: i64,
        }
    };
}

backup_count_struct!(
    #[derive(Debug, Clone, Serialize, Deserialize, Default)]
    BackupCounts
);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseInfo {
    pub schema_version: i64,
    pub integrity: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntryRecord {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordingRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription_id: Option<String>,
    pub entry: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissingRecording {
    pub transcription_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortableCredential {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub secret: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub azure_region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortableCredentialIssue {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortableCredentials {
    pub version: u32,
    pub credentials: Vec<PortableCredential>,
    pub unrecoverable: Vec<PortableCredentialIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupManifest {
    pub format: String,
    pub format_version: u32,
    pub min_restore_version: u32,
    pub app_version: String,
    pub source_platform: String,
    pub created_at: String,
    pub included: IncludedCategories,
    pub counts: BackupCounts,
    pub database: DatabaseInfo,
    pub entries: Vec<EntryRecord>,
    pub recordings: Vec<RecordingRecord>,
    pub missing_recordings: Vec<MissingRecording>,
    #[serde(default)]
    pub credential_issues: Vec<PortableCredentialIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupIncludedView {
    pub database: bool,
    pub frontend: bool,
    pub recordings: bool,
    pub assets: bool,
    pub models: bool,
    pub credentials: bool,
}

backup_count_struct!(
    #[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
    #[serde(rename_all = "camelCase")]
    BackupCountsView
);

impl From<&BackupCounts> for BackupCountsView {
    fn from(counts: &BackupCounts) -> Self {
        Self {
            transcriptions: counts.transcriptions,
            recordings: counts.recordings,
            missing_recordings: counts.missing_recordings,
            dictionary_terms: counts.dictionary_terms,
            tones: counts.tones,
            api_keys: counts.api_keys,
            conversations: counts.conversations,
            chat_messages: counts.chat_messages,
            paired_devices: counts.paired_devices,
            app_targets: counts.app_targets,
            hotkeys: counts.hotkeys,
            daily_activity_days: counts.daily_activity_days,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub format_version: u32,
    pub app_version: String,
    pub source_platform: String,
    pub created_at: String,
    pub included: BackupIncludedView,
    pub counts: BackupCountsView,
    pub database_schema_version: i64,
    pub database_schema_supported: bool,
    pub archive_size_bytes: u64,
    pub archive_modified_ms: u64,
    pub archive_sha256: String,
    pub compatibility_warnings: Vec<String>,
    pub credential_issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateResult {
    pub path: String,
    pub size_bytes: u64,
    pub counts: BackupCountsView,
    pub included: BackupIncludedView,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreResult {
    pub counts: BackupCountsView,
    pub credentials_restored: i64,
    pub credential_issues: Vec<String>,
    pub orphan_recordings: i64,
    pub frontend_included: bool,
    pub frontend_state: Option<String>,
    pub application_storage: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupProgressPayload {
    pub operation: String,
    pub stage: String,
    pub processed_bytes: u64,
    pub total_bytes: u64,
}

const OPERATION_IDLE: u8 = 0;
const OPERATION_STARTING: u8 = 1;
const OPERATION_RUNNING: u8 = 2;
const OPERATION_COMMITTING: u8 = 3;
const OPERATION_CANCELLING: u8 = 4;

#[derive(Default)]
pub struct BackupOperationState {
    phase: AtomicU8,
    operation: AtomicU64,
}

pub struct BackupOperationGuard<'a> {
    state: &'a BackupOperationState,
}

impl BackupOperationState {
    pub fn begin(&self, operation: &str) -> BackupResult<BackupOperationGuard<'_>> {
        if operation.is_empty() {
            return Err(BackupError::InvalidInput(
                "A backup operation needs a name.".to_string(),
            ));
        }
        self.phase
            .compare_exchange(
                OPERATION_IDLE,
                OPERATION_STARTING,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .map_err(|_| {
                BackupError::Busy("Another backup or restore is already running.".to_string())
            })?;
        self.operation.fetch_add(1, Ordering::AcqRel);
        self.phase.store(OPERATION_RUNNING, Ordering::Release);
        Ok(BackupOperationGuard { state: self })
    }

    pub fn cancel(&self) -> bool {
        match self.phase.compare_exchange(
            OPERATION_RUNNING,
            OPERATION_CANCELLING,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => true,
            Err(OPERATION_CANCELLING) => true,
            Err(_) => false,
        }
    }

    pub fn check_cancelled(&self) -> BackupResult<()> {
        if self.phase.load(Ordering::Acquire) == OPERATION_CANCELLING {
            return Err(BackupError::Cancelled);
        }
        Ok(())
    }

    /// Close the cancellation window before the native restore hands its
    /// profile to the frontend. A cancel that arrived earlier is still visible
    /// through `check_cancelled`, which the caller checks first.
    pub fn begin_commit(&self) -> BackupResult<()> {
        match self.phase.compare_exchange(
            OPERATION_RUNNING,
            OPERATION_COMMITTING,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => Ok(()),
            Err(OPERATION_CANCELLING) => Err(BackupError::Cancelled),
            Err(_) => Err(BackupError::Busy(
                "The operation is already finishing.".to_string(),
            )),
        }
    }

    fn id(&self) -> u64 {
        self.operation.load(Ordering::Acquire)
    }
}

impl Drop for BackupOperationGuard<'_> {
    fn drop(&mut self) {
        self.state.phase.store(OPERATION_IDLE, Ordering::Release);
    }
}

pub fn emit_progress(
    app: &AppHandle,
    operation: &str,
    stage: &str,
    processed_bytes: u64,
    total_bytes: u64,
) {
    let _ = app.emit(
        EVT_BACKUP_PROGRESS,
        BackupProgressPayload {
            operation: operation.to_string(),
            stage: stage.to_string(),
            processed_bytes,
            total_bytes,
        },
    );
}

/// One process-wide lease. A second backup, restore or inspect cannot start
/// while another holds it, and a cancel request reaches the running operation.
pub static BACKUP_OPERATION: std::sync::LazyLock<BackupOperationState> =
    std::sync::LazyLock::new(BackupOperationState::default);

pub fn operation_id(state: &BackupOperationState) -> String {
    state.id().to_string()
}

/// A stored credential that restore would refuse is reported at creation time,
/// so a backup never promises a key it cannot install.
pub(crate) fn portable_credential_problem(
    provider: &str,
    base_url: Option<&str>,
    azure_region: Option<&str>,
    secret: &str,
) -> Option<&'static str> {
    let provider = provider.trim();
    if provider.is_empty() || provider.len() > 128 || provider.chars().any(char::is_control) {
        return Some("The stored key has invalid metadata.");
    }
    let base_url = base_url.map(str::trim).filter(|url| !url.is_empty());
    if base_url.is_some_and(|url| url.len() > 2048 || url.chars().any(char::is_control)) {
        return Some("The stored endpoint is not valid.");
    }
    let azure_region = azure_region
        .map(str::trim)
        .filter(|region| !region.is_empty());
    if azure_region.is_some_and(|region| region.len() > 128 || region.chars().any(char::is_control))
    {
        return Some("The stored Azure region is not valid.");
    }
    let empty_key_allowed = secret.is_empty() && provider_allows_empty_key(provider);
    if secret.is_empty() && !empty_key_allowed {
        return Some("The stored key has no value.");
    }
    if secret.len() > 16_384 || secret.chars().any(char::is_control) || secret.trim() != secret {
        return Some("The stored key has an invalid value.");
    }
    if !credential_metadata_is_valid(provider, base_url, azure_region) {
        return Some("The stored endpoint is not valid.");
    }
    None
}

/// A rename is durable only after the parent directory entry is synced on
/// Unix. Windows already asks for write-through in `replace_file`.
pub fn sync_parent_dir(path: &Path) -> BackupResult<()> {
    #[cfg(unix)]
    {
        let parent = path.parent().ok_or_else(|| {
            BackupError::Io("The published file has no parent folder.".to_string())
        })?;
        let directory = std::fs::File::open(parent)
            .map_err(|error| io_context("Could not open the parent folder", error))?;
        directory
            .sync_all()
            .map_err(|error| io_context("Could not flush the parent folder", error))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

pub fn validate_password(password: &str) -> BackupResult<()> {
    let length = password.chars().count();
    if length < MIN_PASSWORD_CHARS {
        return Err(BackupError::InvalidInput(format!(
            "Use a backup password of at least {MIN_PASSWORD_CHARS} characters."
        )));
    }
    if length > MAX_PASSWORD_CHARS {
        return Err(BackupError::InvalidInput(format!(
            "Use a backup password of at most {MAX_PASSWORD_CHARS} characters."
        )));
    }
    Ok(())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex_lower(Sha256::digest(bytes).as_slice())
}

fn sha256_file_with_check(
    path: &std::path::Path,
    check: impl Fn() -> BackupResult<()>,
) -> BackupResult<String> {
    use std::io::Read;

    let mut file = std::fs::File::open(path)
        .map_err(|error| io_context("Could not read the backup archive", error))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        check()?;
        let read = file
            .read(&mut buffer)
            .map_err(|error| io_context("Could not read the backup archive", error))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    check()?;
    Ok(hex_lower(hasher.finalize().as_slice()))
}

pub fn sha256_file(path: &std::path::Path) -> BackupResult<String> {
    sha256_file_with_check(path, || Ok(()))
}

pub fn sha256_file_cancellable(
    path: &std::path::Path,
    state: &BackupOperationState,
) -> BackupResult<String> {
    sha256_file_with_check(path, || state.check_cancelled())
}

pub fn platform_name() -> String {
    std::env::consts::OS.to_string()
}

pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// A staging directory under app data, created with owner-only permissions and
/// removed on drop. It holds decrypted plaintext, so it must never live in a
/// shared temporary directory.
pub struct StagingDir {
    path: PathBuf,
}

impl StagingDir {
    pub fn create(app: &AppHandle, prefix: &str) -> BackupResult<Self> {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|error| io_context("Could not resolve the app data directory", error))?;
        std::fs::create_dir_all(&app_data)
            .map_err(|error| io_context("Could not create the app data directory", error))?;
        let root = ensure_work_subdir(&app_data, "staging")?;
        remove_entries(&root);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let path = root.join(format!("{prefix}-{}-{stamp}", std::process::id()));
        std::fs::create_dir(&path)
            .map_err(|error| io_context("Could not create a private staging directory", error))?;
        restrict_to_owner(&path)?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// A crash can leave a decrypted payload behind. Backup operations are
/// serialized, so every child of the app-owned staging folder is stale.
///
/// The same crash can also leave the staged database copy beside the live
/// database, named for the process that died. Nothing else in a later launch
/// matches that name, so startup collects it here.
pub fn cleanup_stale_staging(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(db_path) = crate::system::paths::database_path(app) {
        restore::cleanup_stale_install_copies(&db_path);
    }
    let Ok(app_data) = app.path().app_data_dir() else {
        return;
    };
    remove_entries(&work_subdir_path(&app_data, "staging"));
}

pub(crate) fn work_subdir_path(app_data: &Path, name: &str) -> PathBuf {
    app_data.join(BACKUP_WORK_DIR).join(name)
}

pub(crate) fn ensure_work_subdir(app_data: &Path, name: &str) -> BackupResult<PathBuf> {
    let root = app_data.join(BACKUP_WORK_DIR);
    std::fs::create_dir_all(&root)
        .map_err(|error| io_context("Could not create the backup work folder", error))?;
    restrict_to_owner(&root)?;
    sync_parent_dir(&root)?;
    let path = root.join(name);
    match std::fs::create_dir(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(io_context("Could not create the backup work folder", error)),
    }
    // An earlier call may have created the folder and failed to sync its
    // parent, so retry the sync for an existing folder too. Startup must never
    // find a durable marker whose recovery folder entry was never flushed.
    sync_parent_dir(&path)?;
    restrict_to_owner(&path)?;
    Ok(path)
}

fn work_dir_is_linked(dir: &Path) -> bool {
    [Some(dir), dir.parent()].into_iter().flatten().any(|path| {
        std::fs::symlink_metadata(path)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(true)
    })
}

pub(crate) fn remove_entries(dir: &Path) {
    if work_dir_is_linked(dir) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let _ = std::fs::remove_dir_all(path);
        } else {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(unix)]
fn restrict_to_owner(path: &std::path::Path) -> BackupResult<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = std::fs::metadata(path)
        .map_err(|error| io_context("Could not read staging permissions", error))?
        .permissions();
    permissions.set_mode(0o700);
    std::fs::set_permissions(path, permissions)
        .map_err(|error| io_context("Could not protect the staging directory", error))
}

#[cfg(not(unix))]
fn restrict_to_owner(_path: &std::path::Path) -> BackupResult<()> {
    Ok(())
}

/// Whether a path component is safe to materialise on any supported platform.
pub fn is_safe_component(component: &str) -> bool {
    if component.is_empty()
        || component == "."
        || component == ".."
        || component.contains('/')
        || component.contains('\\')
        || component.contains('\0')
        || component.contains(':')
        || component
            .chars()
            .any(|character| matches!(character, '<' | '>' | '"' | '|' | '?' | '*'))
        || component.len() > 255
        || component.ends_with('.')
        || component.ends_with(' ')
        || component.chars().any(char::is_control)
    {
        return false;
    }
    // Windows resolves these names to devices in every directory. A backup
    // written on another platform must not create a path Windows cannot open.
    let stem = component
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CLOCK$" | "CONIN$" | "CONOUT$"
    ) || (stem.starts_with("COM") || stem.starts_with("LPT"))
        && matches!(
            stem.get(3..),
            Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        );
    !reserved
}

/// The frontend payloads are opaque JSON to Rust, but both sides rely on their
/// shape: the store is an object and application storage is an object of text.
/// Returns the reason a payload cannot be carried, or `None` when it is valid.
pub fn frontend_payload_problem(entry: &str, raw: &str) -> Option<String> {
    let parsed: serde_json::Value = match serde_json::from_str(raw) {
        Ok(parsed) => parsed,
        Err(_) => return Some("The settings are not valid JSON.".to_string()),
    };
    let object = match parsed.as_object() {
        Some(object) => object,
        None => return Some("The settings are not an object.".to_string()),
    };
    if entry == FRONTEND_STORAGE_ENTRY && object.values().any(|value| !value.is_string()) {
        return Some("The settings contain a non-text value.".to_string());
    }
    None
}

/// Validate an archive-relative entry path and return its components.
pub fn validate_entry_path(path: &str) -> BackupResult<Vec<&str>> {
    if path.is_empty() || path.len() > 4096 {
        return Err(BackupError::Unsupported(
            "The archive contains an entry with an invalid path.".to_string(),
        ));
    }
    if path.starts_with('/') || path.starts_with('\\') || path.contains('\\') {
        return Err(BackupError::Unsupported(
            "The archive contains an absolute or backslash-separated path.".to_string(),
        ));
    }
    let components: Vec<&str> = path.split('/').collect();
    for component in &components {
        if !is_safe_component(component) {
            return Err(BackupError::Unsupported(
                "The archive contains a path that could escape the restore staging area."
                    .to_string(),
            ));
        }
    }
    Ok(components)
}

#[cfg(test)]
mod tests {
    use super::{
        copy_to_new_file, ensure_work_subdir, frontend_payload_problem, is_safe_component,
        portable_credential_problem, publish_file, remove_entries, validate_entry_path,
        validate_password, work_subdir_path, FRONTEND_STATE_ENTRY, FRONTEND_STORAGE_ENTRY,
        MAX_PASSWORD_CHARS, MIN_PASSWORD_CHARS,
    };

    #[test]
    fn ensure_work_subdir_is_idempotent_for_an_existing_directory() {
        let dir = tempfile::tempdir().unwrap();

        let first = ensure_work_subdir(dir.path(), "recovery").unwrap();
        let second = ensure_work_subdir(dir.path(), "recovery").unwrap();

        assert_eq!(first, second);
        assert!(first.is_dir());
    }

    #[test]
    fn the_no_link_fallback_refuses_an_existing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let temp = dir.path().join("payload.part");
        let destination = dir.path().join("profile.mvbackup");
        std::fs::write(&temp, b"new").unwrap();
        std::fs::write(&destination, b"old").unwrap();

        assert!(copy_to_new_file(&temp, &destination, &temp, "publish").is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"old");
        assert!(!temp.exists());
    }

    #[test]
    fn the_no_link_fallback_copies_a_new_destination() {
        let dir = tempfile::tempdir().unwrap();
        let temp = dir.path().join("payload.part");
        let destination = dir.path().join("profile.mvbackup");
        std::fs::write(&temp, b"new").unwrap();

        copy_to_new_file(&temp, &destination, &temp, "publish").unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"new");
        assert!(!temp.exists());
    }

    #[test]
    fn publishing_without_overwrite_keeps_a_file_that_appeared_late() {
        let dir = tempfile::tempdir().unwrap();
        let temp = dir.path().join("payload.part");
        let destination = dir.path().join("profile.mvbackup");
        std::fs::write(&temp, b"new").unwrap();
        std::fs::write(&destination, b"old").unwrap();

        assert!(publish_file(&temp, &destination, false, "publish").is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"old");
        assert!(!temp.exists());
    }

    #[test]
    fn staging_cleanup_stays_inside_the_work_folder() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let legacy = app_data.join("backup-staging-1-1");
        std::fs::create_dir(&legacy).unwrap();
        let staging = work_subdir_path(app_data, "staging");
        std::fs::create_dir_all(staging.join("backup-staging-1-1")).unwrap();

        remove_entries(&staging);

        assert!(legacy.exists());
        assert!(!staging.join("backup-staging-1-1").exists());
    }

    #[test]
    fn sha256_file_matches_the_in_memory_digest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.mvbackup");
        let bytes: Vec<u8> = (0..200_000).map(|value| (value % 251) as u8).collect();
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(
            super::sha256_file(&path).unwrap(),
            super::sha256_hex(&bytes)
        );
    }

    #[test]
    fn sha256_file_stops_when_the_operation_is_cancelled() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.mvbackup");
        std::fs::write(&path, vec![0u8; 200_000]).unwrap();
        let state = super::BackupOperationState::default();
        let _guard = state.begin("restore").expect("operation starts");
        assert!(state.cancel());

        assert!(matches!(
            super::sha256_file_cancellable(&path, &state),
            Err(super::BackupError::Cancelled)
        ));
    }

    #[test]
    fn an_empty_operation_name_does_not_hold_the_lease() {
        let state = super::BackupOperationState::default();
        assert!(state.begin("").is_err());
        assert!(state.begin("inspect").is_ok());
    }

    #[test]
    fn cancel_only_accepts_a_running_operation() {
        let state = super::BackupOperationState::default();
        assert!(!state.cancel());
        let guard = state.begin("create").expect("operation starts");
        assert!(state.cancel());
        assert!(state.check_cancelled().is_err());
        drop(guard);
        assert!(!state.cancel());
    }

    #[test]
    fn cancel_and_commit_cannot_both_win() {
        let state = super::BackupOperationState::default();
        let guard = state.begin("restore").expect("operation starts");
        state.begin_commit().expect("commit starts");
        assert!(!state.cancel());
        drop(guard);

        let guard = state.begin("restore").expect("operation restarts");
        assert!(state.cancel());
        assert!(state.begin_commit().is_err());
        drop(guard);
    }

    #[test]
    fn backup_passwords_are_bounded_at_both_ends() {
        assert!(validate_password(&"a".repeat(MIN_PASSWORD_CHARS - 1)).is_err());
        assert!(validate_password(&"a".repeat(MIN_PASSWORD_CHARS)).is_ok());
        assert!(validate_password(&"a".repeat(MAX_PASSWORD_CHARS)).is_ok());
        assert!(validate_password(&"a".repeat(MAX_PASSWORD_CHARS + 1)).is_err());
        assert!(validate_password(&"a".repeat(1025)).is_err());
    }

    #[test]
    fn portable_names_reject_windows_reserved_characters_and_devices() {
        assert!(!is_safe_component("invoice?.png"));
        assert!(!is_safe_component("invoice*.png"));
        assert!(!is_safe_component("COM¹.txt"));
        assert!(!is_safe_component("LPT³.log"));
        assert!(!is_safe_component("CON.txt"));
        assert!(!is_safe_component("NUL"));
        assert!(is_safe_component("invoice-2026.png"));
        assert!(is_safe_component("COM10.txt"));
    }

    #[test]
    fn credentials_that_restore_would_refuse_are_reported_at_creation() {
        let long_url = format!("https://example.test/{}", "a".repeat(2048));
        assert_eq!(
            portable_credential_problem("openai", Some(&long_url), None, "sk-test"),
            Some("The stored endpoint is not valid.")
        );
        assert_eq!(
            portable_credential_problem("openai", None, None, ""),
            Some("The stored key has no value.")
        );
        assert!(portable_credential_problem("openai", None, None, "sk-test").is_none());
    }

    #[test]
    fn frontend_state_must_be_a_json_object() {
        assert!(frontend_payload_problem(FRONTEND_STATE_ENTRY, r#"{"theme":"dark"}"#).is_none());
        assert!(frontend_payload_problem(FRONTEND_STATE_ENTRY, "[]").is_some());
        assert!(frontend_payload_problem(FRONTEND_STATE_ENTRY, "null").is_some());
        assert!(frontend_payload_problem(FRONTEND_STATE_ENTRY, "not json").is_some());
    }

    #[test]
    fn application_storage_must_map_keys_to_strings() {
        assert!(frontend_payload_problem(
            FRONTEND_STORAGE_ENTRY,
            r#"{"mausvoice:onboarded-at":"2026-01-01"}"#
        )
        .is_none());
        assert!(frontend_payload_problem(FRONTEND_STORAGE_ENTRY, r#"{"key":1}"#).is_some());
        assert!(frontend_payload_problem(FRONTEND_STORAGE_ENTRY, r#"{"key":null}"#).is_some());
        assert!(frontend_payload_problem(FRONTEND_STORAGE_ENTRY, r#"[]"#).is_some());
    }

    #[test]
    fn entry_paths_reject_absolute_traversal_and_backslashes() {
        assert!(validate_entry_path("media/recordings/one.wav").is_ok());
        assert!(validate_entry_path("../outside").is_err());
        assert!(validate_entry_path("media/../../outside").is_err());
        assert!(validate_entry_path("/absolute").is_err());
        assert!(validate_entry_path("media\\windows").is_err());
    }
}
