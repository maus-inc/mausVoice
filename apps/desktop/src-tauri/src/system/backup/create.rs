use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use tauri::{AppHandle, Manager};
use unicode_normalization::UnicodeNormalization;

use super::{
    app_version, emit_progress, io_context, now_rfc3339, operation_id, platform_name,
    portable_credential_problem, validate_password, BackupCounts, BackupCountsView,
    BackupCreateResult, BackupError, BackupManifest, BackupOperationState, BackupResult,
    DatabaseInfo, EntryRecord, IncludedCategories, MissingRecording, PortableCredential,
    PortableCredentialIssue, PortableCredentials, RecordingRecord, StagingDir, ASSETS_PREFIX,
    BACKUP_EXTENSION, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MIN_RESTORE_VERSION,
    CREDENTIALS_ENTRY, DATABASE_ENTRY, FRONTEND_STATE_ENTRY, FRONTEND_STORAGE_ENTRY,
    MANIFEST_ENTRY, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_SINGLE_ENTRY_BYTES,
    MAX_UNCOMPRESSED_BYTES, MODELS_PREFIX, RECORDINGS_PREFIX,
};
use crate::db::local_data_write_gate;
use crate::domain::{ApiKeyCredentialIssue, ApiKeyCredentialStatus};
use crate::system::audio_store;
use crate::system::crypto::inspect_api_key_credential;
use crate::system::paths;
use crate::system::storage_repo::StorageRepo;

#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateBackupRequest {
    pub destination: String,
    pub password: String,
    #[serde(default = "default_include_models")]
    pub include_models: bool,
    #[serde(default)]
    pub replace_existing: bool,
    pub frontend_state: Option<String>,
    pub application_storage: Option<String>,
}

fn default_include_models() -> bool {
    true
}

type WrittenEntries = HashMap<String, (u64, String)>;

struct PlannedEntry {
    entry_path: String,
    source: EntrySource,
    compress: bool,
    recording_id: Option<String>,
}

enum EntrySource {
    File(PathBuf),
    FileHandle { file: std::fs::File, size: u64 },
    ManagedAudio(OsString),
    ManagedStorage(PathBuf),
    Bytes(Vec<u8>),
}

struct ProgressEmitter {
    app: AppHandle,
    operation: String,
    stage: String,
    processed: u64,
    total: u64,
    next_report: u64,
}

impl ProgressEmitter {
    fn stage(&mut self, stage: &str) {
        if self.stage == stage {
            return;
        }
        self.stage = stage.to_string();
        emit_progress(
            &self.app,
            &self.operation,
            &self.stage,
            self.processed,
            self.total,
        );
    }

    fn report(&mut self, processed: u64) {
        self.processed = processed;
        if processed < self.next_report && processed < self.total {
            return;
        }
        emit_progress(
            &self.app,
            &self.operation,
            &self.stage,
            self.processed,
            self.total,
        );
        self.next_report = processed.saturating_add(super::archive::PROGRESS_STEP_BYTES);
    }
}

pub async fn create_backup(
    app: &AppHandle,
    database: &crate::state::OptionKeyDatabase,
    state: &'static BackupOperationState,
    request: CreateBackupRequest,
) -> BackupResult<BackupCreateResult> {
    let _guard = state.begin("create")?;
    validate_password(&request.password)?;
    let destination = normalize_destination(&request.destination)?;
    if destination_is_in_work_tree(app, &destination) {
        return Err(BackupError::InvalidInput(
            "Choose a backup location outside the app's backup work folder.".to_string(),
        ));
    }
    let selected = Path::new(request.destination.trim());
    if selected != destination.as_path() && destination.exists() {
        return Err(BackupError::InvalidInput(
            "A backup already exists at the .mvbackup path for that name. Choose another name so the existing file is not replaced without confirmation."
                .to_string(),
        ));
    }
    let replace_existing =
        request.replace_existing && selected == destination.as_path() && destination.exists();
    if destination.exists() && !replace_existing {
        return Err(BackupError::InvalidInput(
            "A backup already exists at that path. Choose another name so the existing file is not replaced."
                .to_string(),
        ));
    }
    if super::restore::has_pending_restore(app)? {
        return Err(BackupError::Busy(
            "A restored profile is still waiting to finish. Restart mausVoice before creating a backup."
                .to_string(),
        ));
    }
    let operation = operation_id(state);
    emit_progress(app, &operation, "preparing", 0, 0);

    // Hold the write gate for the whole snapshot and archive, so a recording
    // deleted mid-backup cannot leave a database row without its audio file.
    let _write_guard = local_data_write_gate::lock_local_data_write(None)
        .await
        .map_err(|error| BackupError::Busy(error.to_string()))?;
    state.check_cancelled()?;

    let staging = StagingDir::create(app, "backup-staging")?;
    let snapshot_path = staging.path().join("profile.sqlite");
    let live_pool = database.pool();
    snapshot_database(&live_pool, &snapshot_path).await?;
    // Read the manifest data from the snapshot, not the live database. The
    // write gate blocks renderer writes, but native writers can still add a
    // recording row after VACUUM INTO finishes.
    let snapshot = open_snapshot_pool(&snapshot_path).await?;
    let integrity = verify_snapshot(&snapshot).await?;
    let counts = read_counts(&snapshot).await?;
    let schema_version = read_schema_version(&snapshot).await?;

    let frontend_state = validate_frontend_payload(
        FRONTEND_STATE_ENTRY,
        "frontend state",
        request.frontend_state.as_deref(),
    )?;
    let application_storage = validate_frontend_payload(
        FRONTEND_STORAGE_ENTRY,
        "application storage",
        request.application_storage.as_deref(),
    )?;

    let credentials = collect_credentials(&snapshot).await?;
    let audio_rows = read_audio_rows(&snapshot).await?;
    // The archive carries recordings under its own names and relinks them on
    // restore, so keep the source machine's absolute audio paths out of the
    // database snapshot as well as out of the manifest. The snapshot is opened
    // in rollback-journal mode so the update is part of the single archived
    // file rather than a sidecar WAL.
    sqlx::query_scalar::<_, String>("PRAGMA journal_mode = DELETE")
        .fetch_one(&snapshot)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not prepare the database snapshot for archiving: {error}"
            ))
        })?;
    sqlx::query("UPDATE transcriptions SET audio_path = NULL")
        .execute(&snapshot)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not clear source recording paths from the snapshot: {error}"
            ))
        })?;
    snapshot.close().await;

    let model_entries = if request.include_models {
        collect_models(app)?
    } else {
        Vec::new()
    };
    let models_included = !model_entries.is_empty();
    let included = IncludedCategories {
        database: true,
        frontend: frontend_state.is_some() || application_storage.is_some(),
        recordings: true,
        assets: true,
        models: models_included,
        credentials: true,
    };

    let app_for_blocking = app.clone();
    let staging_path = staging.path().to_path_buf();
    let destination_for_blocking = destination.clone();
    let password = request.password.clone();

    let included_view = super::BackupIncludedView {
        database: included.database,
        frontend: included.frontend,
        recordings: included.recordings,
        assets: included.assets,
        models: included.models,
        credentials: included.credentials,
    };
    let (warnings, counts) = tauri::async_runtime::spawn_blocking(move || {
        write_archive(
            &app_for_blocking,
            &staging_path,
            &snapshot_path_for(&staging_path),
            frontend_state,
            application_storage,
            credentials,
            audio_rows,
            model_entries,
            counts,
            included,
            schema_version,
            integrity,
            &destination_for_blocking,
            replace_existing,
            &password,
            state,
            &operation,
        )
    })
    .await
    .map_err(|error| BackupError::Io(format!("Backup task failed: {error}")))??;

    let size_bytes = tokio::fs::metadata(&destination)
        .await
        .map_err(|error| io_context("Could not read the finished backup", error))?
        .len();
    Ok(BackupCreateResult {
        path: destination.to_string_lossy().to_string(),
        size_bytes,
        counts: BackupCountsView::from(&counts),
        included: included_view,
        warnings,
    })
}

fn snapshot_path_for(staging: &Path) -> PathBuf {
    staging.join("profile.sqlite")
}

fn destination_is_in_work_tree(app: &AppHandle, destination: &Path) -> bool {
    let Ok(app_data) = app.path().app_data_dir() else {
        return false;
    };
    let work_root = app_data.join(super::BACKUP_WORK_DIR);
    if destination.starts_with(&work_root) {
        return true;
    }
    let Ok(work_root) = work_root.canonicalize() else {
        return false;
    };
    destination
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .is_some_and(|parent| parent.starts_with(&work_root))
}

pub(crate) fn normalize_destination(raw: &str) -> BackupResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(BackupError::InvalidInput(
            "Choose where to save the backup.".to_string(),
        ));
    }
    let mut path = PathBuf::from(trimmed);
    let has_backup_extension = path
        .extension()
        .and_then(std::ffi::OsStr::to_str)
        .is_some_and(|extension| extension.eq_ignore_ascii_case(BACKUP_EXTENSION));
    if !has_backup_extension {
        path.set_extension(BACKUP_EXTENSION);
    }
    if path.is_dir() {
        return Err(BackupError::InvalidInput(
            "The backup destination is a folder, not a file.".to_string(),
        ));
    }
    let parent = path.parent().ok_or_else(|| {
        BackupError::InvalidInput("The backup destination has no parent folder.".to_string())
    })?;
    if !parent.is_dir() {
        return Err(BackupError::InvalidInput(
            "The folder for this backup does not exist.".to_string(),
        ));
    }
    Ok(path)
}

async fn snapshot_database(pool: &SqlitePool, destination: &Path) -> BackupResult<()> {
    let target = destination.to_string_lossy().to_string();
    sqlx::query("VACUUM INTO ?1")
        .bind(target)
        .execute(pool)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not take a consistent database snapshot: {error}"
            ))
        })?;
    Ok(())
}

async fn open_snapshot_pool(path: &Path) -> BackupResult<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|error| BackupError::Io(format!("Could not open the database snapshot: {error}")))
}

async fn verify_snapshot(pool: &SqlitePool) -> BackupResult<String> {
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(pool)
        .await
        .map_err(|error| {
            BackupError::Io(format!("Could not verify the database snapshot: {error}"))
        })?;
    if !integrity.eq_ignore_ascii_case("ok") {
        return Err(BackupError::Io(format!(
            "The database snapshot failed its integrity check: {integrity}"
        )));
    }
    Ok("ok".to_string())
}

async fn read_schema_version(pool: &SqlitePool) -> BackupResult<i64> {
    sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations")
        .fetch_one(pool)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not read the database schema version: {error}"
            ))
        })
}

async fn read_counts(pool: &SqlitePool) -> BackupResult<BackupCounts> {
    let row = sqlx::query(
        "SELECT
            (SELECT COUNT(*) FROM transcriptions) AS transcriptions,
            (SELECT COUNT(*) FROM terms) AS dictionary_terms,
            (SELECT COUNT(*) FROM tones) AS tones,
            (SELECT COUNT(*) FROM api_keys) AS api_keys,
            (SELECT COUNT(*) FROM conversations) AS conversations,
            (SELECT COUNT(*) FROM chat_messages) AS chat_messages,
            (SELECT COUNT(*) FROM paired_remote_devices) AS paired_devices,
            (SELECT COUNT(*) FROM app_targets) AS app_targets,
            (SELECT COUNT(*) FROM hotkeys) AS hotkeys,
            (SELECT COUNT(*) FROM daily_word_activity) AS daily_activity_days",
    )
    .fetch_one(pool)
    .await
    .map_err(|error| BackupError::Io(format!("Could not count the profile data: {error}")))?;
    Ok(BackupCounts {
        transcriptions: row.try_get("transcriptions").unwrap_or(0),
        dictionary_terms: row.try_get("dictionary_terms").unwrap_or(0),
        tones: row.try_get("tones").unwrap_or(0),
        api_keys: row.try_get("api_keys").unwrap_or(0),
        conversations: row.try_get("conversations").unwrap_or(0),
        chat_messages: row.try_get("chat_messages").unwrap_or(0),
        paired_devices: row.try_get("paired_devices").unwrap_or(0),
        app_targets: row.try_get("app_targets").unwrap_or(0),
        hotkeys: row.try_get("hotkeys").unwrap_or(0),
        daily_activity_days: row.try_get("daily_activity_days").unwrap_or(0),
        ..BackupCounts::default()
    })
}

async fn read_audio_rows(pool: &SqlitePool) -> BackupResult<Vec<(String, String)>> {
    let rows = sqlx::query(
        "SELECT id, audio_path FROM transcriptions
         WHERE audio_path IS NOT NULL AND audio_path != ''",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| BackupError::Io(format!("Could not read the recording list: {error}")))?;
    let mut audio_rows = Vec::with_capacity(rows.len());
    for row in rows {
        let id: String = row
            .try_get("id")
            .map_err(|error| BackupError::Io(format!("Could not read a recording id: {error}")))?;
        let audio_path: String = row.try_get("audio_path").map_err(|error| {
            BackupError::Io(format!("Could not read a recording path: {error}"))
        })?;
        audio_rows.push((id, audio_path));
    }
    Ok(audio_rows)
}

async fn collect_credentials(pool: &SqlitePool) -> BackupResult<PortableCredentials> {
    let rows = sqlx::query(
        "SELECT id, name, provider, salt, key_ciphertext, base_url, azure_region FROM api_keys",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| BackupError::Io(format!("Could not read the stored API keys: {error}")))?;

    let mut credentials = Vec::new();
    let mut unrecoverable = Vec::new();
    for row in rows {
        let id: String = row
            .try_get("id")
            .map_err(|error| BackupError::Io(format!("Could not read an API key id: {error}")))?;
        let name: String = row.try_get("name").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the name of a stored API key: {error}"
            ))
        })?;
        let provider: String = row.try_get("provider").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the provider of a stored API key: {error}"
            ))
        })?;
        let salt: String = row.try_get("salt").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the salt of a stored API key: {error}"
            ))
        })?;
        let ciphertext: String = row.try_get("key_ciphertext").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the ciphertext of a stored API key: {error}"
            ))
        })?;
        let base_url: Option<String> = row.try_get("base_url").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the endpoint of a stored API key: {error}"
            ))
        })?;
        let azure_region: Option<String> = row.try_get("azure_region").map_err(|error| {
            BackupError::Io(format!(
                "Could not read the Azure region of a stored API key: {error}"
            ))
        })?;
        let inspection = inspect_api_key_credential(
            &provider,
            &salt,
            &ciphertext,
            base_url.as_deref(),
            azure_region.as_deref(),
        );
        match (inspection.status, inspection.key_full) {
            (ApiKeyCredentialStatus::Usable, Some(secret)) => {
                if let Some(reason) = portable_credential_problem(
                    &provider,
                    base_url.as_deref(),
                    azure_region.as_deref(),
                    &secret,
                ) {
                    unrecoverable.push(PortableCredentialIssue {
                        id,
                        name,
                        provider,
                        reason: reason.to_string(),
                    });
                    continue;
                }
                credentials.push(PortableCredential {
                    id,
                    name,
                    provider,
                    secret,
                    base_url,
                    azure_region,
                });
            }
            (_, _) => unrecoverable.push(PortableCredentialIssue {
                id,
                name,
                provider,
                reason: credential_issue_reason(inspection.issue),
            }),
        }
    }
    Ok(PortableCredentials {
        version: 1,
        credentials,
        unrecoverable,
    })
}

fn credential_issue_reason(issue: Option<ApiKeyCredentialIssue>) -> String {
    match issue {
        Some(ApiKeyCredentialIssue::LegacyEncryption) => {
            "Created by an older version of mausVoice. Re-enter this key after restoring."
                .to_string()
        }
        Some(ApiKeyCredentialIssue::MissingKey) => {
            "No key was stored for this provider.".to_string()
        }
        Some(ApiKeyCredentialIssue::InvalidKeyFormat) => {
            "The stored key has an invalid format. Re-enter it after restoring.".to_string()
        }
        Some(ApiKeyCredentialIssue::MissingEndpoint) => {
            "The provider endpoint is missing.".to_string()
        }
        Some(ApiKeyCredentialIssue::MissingRegion) => "The Azure region is missing.".to_string(),
        Some(ApiKeyCredentialIssue::DecryptionFailed) | None => {
            "mausVoice could not decrypt this key on this device. Re-enter it after restoring."
                .to_string()
        }
    }
}

fn validate_frontend_payload(
    entry: &str,
    label: &str,
    value: Option<&str>,
) -> BackupResult<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    if raw.len() as u64 > super::MAX_FRONTEND_BYTES {
        return Err(BackupError::InvalidInput(format!(
            "The {label} payload is too large to include in a backup."
        )));
    }
    if let Some(problem) = super::frontend_payload_problem(entry, raw) {
        return Err(BackupError::InvalidInput(format!(
            "The {label} payload cannot be backed up. {problem}"
        )));
    }
    Ok(Some(raw.to_string()))
}

#[allow(clippy::too_many_arguments)]
fn build_entries(
    app: &AppHandle,
    snapshot_path: &Path,
    frontend_state: Option<String>,
    application_storage: Option<String>,
    credentials: &PortableCredentials,
    audio_rows: &[(String, String)],
    model_entries: Vec<PlannedEntry>,
    counts: &mut BackupCounts,
    warnings: &mut Vec<String>,
) -> BackupResult<(Vec<PlannedEntry>, Vec<MissingRecording>)> {
    let mut entries = vec![PlannedEntry {
        entry_path: DATABASE_ENTRY.to_string(),
        source: EntrySource::File(snapshot_path.to_path_buf()),
        compress: true,
        recording_id: None,
    }];

    if let Some(state_json) = frontend_state {
        entries.push(PlannedEntry {
            entry_path: FRONTEND_STATE_ENTRY.to_string(),
            source: EntrySource::Bytes(state_json.into_bytes()),
            compress: true,
            recording_id: None,
        });
    }
    if let Some(storage_json) = application_storage {
        entries.push(PlannedEntry {
            entry_path: FRONTEND_STORAGE_ENTRY.to_string(),
            source: EntrySource::Bytes(storage_json.into_bytes()),
            compress: true,
            recording_id: None,
        });
    }

    let credentials_json = serde_json::to_vec(credentials)
        .map_err(|error| BackupError::Io(format!("Could not serialize credentials: {error}")))?;
    if credentials_json.len() as u64 > super::MAX_FRONTEND_BYTES {
        return Err(BackupError::Unsupported(
            "This profile has more stored keys than the backup format supports.".to_string(),
        ));
    }
    entries.push(PlannedEntry {
        entry_path: CREDENTIALS_ENTRY.to_string(),
        source: EntrySource::Bytes(credentials_json),
        compress: true,
        recording_id: None,
    });

    let (recording_entries, missing) = collect_recordings(app, audio_rows)?;
    entries.extend(recording_entries);
    counts.recordings = entries
        .iter()
        .filter(|entry| entry.entry_path.starts_with(RECORDINGS_PREFIX))
        .count() as i64;
    counts.missing_recordings = missing.len() as i64;
    entries.extend(collect_assets(app, warnings)?);
    entries.extend(model_entries);
    for issue in &credentials.unrecoverable {
        warnings.push(format!(
            "{} ({}): {}",
            issue.name, issue.provider, issue.reason
        ));
    }
    Ok((entries, missing))
}

/// macOS compares file names after canonical decomposition, so two names that
/// differ only by NFC/NFD form collide even though their bytes differ.
fn folded_entry_key(path: &str) -> String {
    path.nfc().collect::<String>().to_lowercase()
}

/// Asset paths use `/` in the archive. Only the host separator is rewritten:
/// on Unix a backslash is a legal file-name character and must stay literal.
fn normalized_asset_path(relative: &str) -> Option<String> {
    let normalized = relative.replace(std::path::MAIN_SEPARATOR, "/");
    normalized
        .split('/')
        .all(super::is_safe_component)
        .then_some(normalized)
}

fn validate_portable_entry_names(entries: &[PlannedEntry]) -> BackupResult<()> {
    if entries.len() > MAX_ARCHIVE_ENTRIES {
        return Err(BackupError::Unsupported(
            "This profile has more files than the backup format supports.".to_string(),
        ));
    }
    let mut seen_files: HashMap<String, String> = HashMap::new();
    let mut seen_directories: HashMap<String, String> = HashMap::new();
    for entry in entries {
        if super::validate_entry_path(&entry.entry_path).is_err() {
            return Err(BackupError::Unsupported(format!(
                "A file name in this profile cannot be included in a portable backup: {}",
                entry.entry_path
            )));
        }
        let key = folded_entry_key(&entry.entry_path);
        let components: Vec<&str> = key.split('/').collect();
        let mut prefix = String::new();
        for component in components.iter().take(components.len().saturating_sub(1)) {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(component);
            if let Some(existing) = seen_files.get(&prefix) {
                return Err(BackupError::Unsupported(format!(
                    "A file and a folder in this profile differ only by letter case or Unicode form and cannot be restored on every platform: {existing} and {}",
                    entry.entry_path
                )));
            }
            seen_directories
                .entry(prefix.clone())
                .or_insert_with(|| entry.entry_path.clone());
        }
        if let Some(existing) = seen_directories.get(&key) {
            return Err(BackupError::Unsupported(format!(
                "A file and a folder in this profile differ only by letter case or Unicode form and cannot be restored on every platform: {} and {existing}",
                entry.entry_path
            )));
        }
        if let Some(existing) = seen_files.get(&key) {
            return Err(BackupError::Unsupported(format!(
                "Two files in this profile differ only by letter case or Unicode form and cannot be restored on every platform: {existing} and {}",
                entry.entry_path
            )));
        }
        seen_files.insert(key, entry.entry_path.clone());
    }
    Ok(())
}

fn validate_entries(
    app: &AppHandle,
    entries: &[PlannedEntry],
) -> BackupResult<(u64, cap_std::fs::Dir, StorageRepo)> {
    validate_portable_entry_names(entries)?;
    let managed_audio = audio_store::open_managed_audio_dir(app)
        .map_err(|error| io_context("Could not open the managed recordings folder", error))?;
    let storage = StorageRepo::new(app)
        .map_err(|error| io_context("Could not open the managed assets folder", error))?;
    let mut total = 0u64;
    for entry in entries {
        let size = entry_size(entry, &managed_audio, &storage);
        if size > MAX_SINGLE_ENTRY_BYTES {
            return Err(BackupError::Unsupported(
                "A file in this profile is larger than the backup format supports.".to_string(),
            ));
        }
        total = total.saturating_add(size);
    }
    if total > MAX_UNCOMPRESSED_BYTES {
        return Err(BackupError::Unsupported(
            "This profile is larger than the backup format supports. Leave out downloaded models and try again.".to_string(),
        ));
    }
    Ok((total, managed_audio, storage))
}

fn entry_size(
    entry: &PlannedEntry,
    managed_audio: &cap_std::fs::Dir,
    storage: &StorageRepo,
) -> u64 {
    match &entry.source {
        EntrySource::File(path) => std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0),
        EntrySource::FileHandle { size, .. } => *size,
        EntrySource::ManagedAudio(name) => {
            audio_store::managed_file_size(managed_audio, name).unwrap_or(0)
        }
        EntrySource::ManagedStorage(relative) => relative
            .to_str()
            .and_then(|relative| storage.file_size(relative).ok())
            .unwrap_or(0),
        EntrySource::Bytes(bytes) => bytes.len() as u64,
    }
}

fn write_entries(
    entries: &[PlannedEntry],
    zip: &mut zip::ZipWriter<File>,
    emitter: &mut ProgressEmitter,
    managed_audio: &cap_std::fs::Dir,
    storage: &StorageRepo,
    state: &'static BackupOperationState,
) -> BackupResult<(WrittenEntries, Vec<RecordingRecord>)> {
    let mut written: WrittenEntries = HashMap::new();
    let mut recording_records: Vec<RecordingRecord> = Vec::new();
    for entry in entries {
        if state.check_cancelled().is_err() {
            return Err(BackupError::Cancelled);
        }
        emitter.stage(stage_for_entry(&entry.entry_path));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(if entry.compress {
                zip::CompressionMethod::Deflated
            } else {
                zip::CompressionMethod::Stored
            })
            .unix_permissions(0o600)
            // Model files can exceed 4 GiB, so every entry must be allowed to
            // use ZIP64 rather than failing halfway through the archive.
            .large_file(true);
        zip.start_file(&entry.entry_path, options)
            .map_err(|error| io_context("Could not start a backup entry", error))?;
        let cancelled = || state.check_cancelled().is_err();
        let (size, hash) = match &entry.source {
            EntrySource::File(path) => {
                let base = emitter.processed;
                let mut report = |processed: u64| emitter.report(base + processed);
                super::archive::copy_into_zip(path, zip, &cancelled, &mut report)?
            }
            EntrySource::FileHandle { file, .. } => {
                let base = emitter.processed;
                let mut report = |processed: u64| emitter.report(base + processed);
                let file = file
                    .try_clone()
                    .map_err(|error| io_context("Could not read a model file", error))?;
                super::archive::copy_reader_into_zip(file, zip, &cancelled, &mut report)?
            }
            EntrySource::ManagedAudio(name) => {
                let file = audio_store::open_managed_file_for_read(managed_audio, name)
                    .map_err(|error| io_context("Could not read a managed recording", error))?;
                let base = emitter.processed;
                let mut report = |processed: u64| emitter.report(base + processed);
                super::archive::copy_reader_into_zip(file, zip, &cancelled, &mut report)?
            }
            EntrySource::ManagedStorage(relative) => {
                let relative = relative.to_str().ok_or_else(|| {
                    BackupError::Unsupported(
                        "A managed asset path cannot be represented.".to_string(),
                    )
                })?;
                let file = storage
                    .open_file_for_read(relative)
                    .map_err(|error| io_context("Could not read a managed asset", error))?;
                let base = emitter.processed;
                let mut report = |processed: u64| emitter.report(base + processed);
                super::archive::copy_reader_into_zip(file, zip, &cancelled, &mut report)?
            }
            EntrySource::Bytes(bytes) => {
                zip.write_all(bytes)
                    .map_err(|error| io_context("Could not write a backup entry", error))?;
                emitter.processed += bytes.len() as u64;
                emitter.report(emitter.processed);
                (bytes.len() as u64, super::sha256_hex(bytes))
            }
        };
        if emitter.processed > MAX_UNCOMPRESSED_BYTES {
            return Err(BackupError::Unsupported(
                "This profile is larger than the backup format supports. Leave out downloaded models and try again."
                    .to_string(),
            ));
        }
        written.insert(entry.entry_path.clone(), (size, hash.clone()));
        if let Some(record) = recording_record_for(entry, size, hash) {
            recording_records.push(record);
        }
    }
    Ok((written, recording_records))
}

fn recording_record_for(
    entry: &PlannedEntry,
    size: u64,
    sha256: String,
) -> Option<RecordingRecord> {
    entry
        .entry_path
        .starts_with(RECORDINGS_PREFIX)
        .then(|| RecordingRecord {
            transcription_id: entry.recording_id.clone(),
            entry: entry.entry_path.clone(),
            size,
            sha256,
        })
}

#[allow(clippy::too_many_arguments)]
fn build_manifest(
    counts: &BackupCounts,
    included: IncludedCategories,
    schema_version: i64,
    integrity: String,
    written: &WrittenEntries,
    recording_records: Vec<RecordingRecord>,
    missing: Vec<MissingRecording>,
    credential_issues: Vec<PortableCredentialIssue>,
) -> BackupResult<Vec<u8>> {
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.to_string(),
        format_version: BACKUP_FORMAT_VERSION,
        min_restore_version: BACKUP_MIN_RESTORE_VERSION,
        app_version: app_version(),
        source_platform: platform_name(),
        created_at: now_rfc3339(),
        included,
        counts: counts.clone(),
        database: DatabaseInfo {
            schema_version,
            integrity,
        },
        entries: written
            .iter()
            .map(|(path, (size, sha256))| EntryRecord {
                path: path.clone(),
                size: *size,
                sha256: sha256.clone(),
            })
            .collect(),
        recordings: recording_records,
        missing_recordings: missing,
        credential_issues,
    };
    let manifest_json = serde_json::to_vec_pretty(&manifest)
        .map_err(|error| BackupError::Io(format!("Could not serialize the manifest: {error}")))?;
    if manifest_json.len() as u64 > super::MAX_MANIFEST_BYTES {
        return Err(BackupError::Unsupported(
            "This profile has more files than the backup manifest can describe.".to_string(),
        ));
    }
    let written_total = written.values().map(|(size, _)| *size).sum::<u64>();
    if written_total.saturating_add(manifest_json.len() as u64) > MAX_UNCOMPRESSED_BYTES {
        return Err(BackupError::Unsupported(
            "This profile is larger than the backup format supports. Leave out downloaded models and try again."
                .to_string(),
        ));
    }
    Ok(manifest_json)
}

#[allow(clippy::too_many_arguments)]
fn finalize_archive(
    staging: &Path,
    zip_path: &Path,
    destination: &Path,
    replace_existing: bool,
    password: &str,
    total: u64,
    emitter: &mut ProgressEmitter,
    state: &'static BackupOperationState,
) -> BackupResult<()> {
    emitter.stage("encrypting");
    let temp_destination = temporary_destination(destination)?;
    let cancelled = || state.check_cancelled().is_err();
    let mut report = |processed: u64, _total: u64| emitter.report(processed);
    if let Err(error) = super::archive::encrypt_file(
        zip_path,
        &temp_destination,
        password,
        total,
        &cancelled,
        &mut report,
    ) {
        let _ = std::fs::remove_file(&temp_destination);
        return Err(error);
    }
    let _ = std::fs::remove_file(zip_path);
    let encrypted_size = std::fs::metadata(&temp_destination)
        .map(|metadata| metadata.len())
        .unwrap_or(u64::MAX);
    if encrypted_size > MAX_ARCHIVE_BYTES {
        let _ = std::fs::remove_file(&temp_destination);
        return Err(BackupError::Unsupported(
            "This profile is larger than the backup format supports. Leave out downloaded models and try again."
                .to_string(),
        ));
    }

    emitter.stage("verifying");
    let verify_path = staging.join("verify.zip");
    let mut report = |processed: u64, _total: u64| emitter.report(processed);
    if let Err(error) = super::archive::decrypt_file(
        &temp_destination,
        &verify_path,
        password,
        total,
        &cancelled,
        &mut report,
    ) {
        let _ = std::fs::remove_file(&temp_destination);
        return Err(error);
    }
    let verified = match super::archive::read_manifest(&verify_path) {
        Ok(verified) => verified,
        Err(error) => {
            let _ = std::fs::remove_file(&temp_destination);
            return Err(error);
        }
    };
    if verified.format_version != BACKUP_FORMAT_VERSION {
        let _ = std::fs::remove_file(&temp_destination);
        return Err(BackupError::Unsupported(
            "The completed backup did not validate against its own manifest.".to_string(),
        ));
    }
    let _ = std::fs::remove_file(&verify_path);
    if let Err(error) = state.check_cancelled().and_then(|_| state.begin_commit()) {
        let _ = std::fs::remove_file(&temp_destination);
        return Err(error);
    }
    emitter.stage("finalizing");
    super::publish_file(
        &temp_destination,
        destination,
        replace_existing,
        "Could not publish the backup file",
    )?;
    emitter.report(total);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn write_archive(
    app: &AppHandle,
    staging: &Path,
    snapshot_path: &Path,
    frontend_state: Option<String>,
    application_storage: Option<String>,
    credentials: PortableCredentials,
    audio_rows: Vec<(String, String)>,
    model_entries: Vec<PlannedEntry>,
    mut counts: BackupCounts,
    included: IncludedCategories,
    schema_version: i64,
    integrity: String,
    destination: &Path,
    replace_existing: bool,
    password: &str,
    state: &'static BackupOperationState,
    operation: &str,
) -> BackupResult<(Vec<String>, BackupCounts)> {
    let mut warnings = Vec::new();
    let (entries, missing) = build_entries(
        app,
        snapshot_path,
        frontend_state,
        application_storage,
        &credentials,
        &audio_rows,
        model_entries,
        &mut counts,
        &mut warnings,
    )?;
    let (total, managed_audio, storage) = validate_entries(app, &entries)?;

    let zip_path = staging.join("payload.zip");
    let zip_file = File::create(&zip_path)
        .map_err(|error| io_context("Could not create the backup payload", error))?;
    let mut zip = zip::ZipWriter::new(zip_file);
    let mut emitter = ProgressEmitter {
        app: app.clone(),
        operation: operation.to_string(),
        stage: "preparing".to_string(),
        processed: 0,
        total,
        next_report: super::archive::PROGRESS_STEP_BYTES,
    };
    let (written, recording_records) = write_entries(
        &entries,
        &mut zip,
        &mut emitter,
        &managed_audio,
        &storage,
        state,
    )?;

    let manifest_json = build_manifest(
        &counts,
        included,
        schema_version,
        integrity,
        &written,
        recording_records,
        missing,
        credentials.unrecoverable.clone(),
    )?;
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .unix_permissions(0o600);
    zip.start_file(MANIFEST_ENTRY, options)
        .map_err(|error| io_context("Could not write the backup manifest", error))?;
    zip.write_all(&manifest_json)
        .map_err(|error| io_context("Could not write the backup manifest", error))?;
    zip.finish()
        .map_err(|error| io_context("Could not finish the backup payload", error))?;

    finalize_archive(
        staging,
        &zip_path,
        destination,
        replace_existing,
        password,
        total,
        &mut emitter,
        state,
    )?;
    Ok((warnings, counts))
}

fn stage_for_entry(entry_path: &str) -> &'static str {
    if entry_path == DATABASE_ENTRY {
        "database"
    } else if entry_path.starts_with(RECORDINGS_PREFIX) {
        "recordings"
    } else if entry_path.starts_with(ASSETS_PREFIX) {
        "assets"
    } else if entry_path.starts_with(MODELS_PREFIX) {
        "models"
    } else if entry_path == CREDENTIALS_ENTRY {
        "credentials"
    } else {
        "preparing"
    }
}

fn plan_recordings(
    files: &[OsString],
    audio_rows: &[(String, String)],
) -> (Vec<PlannedEntry>, Vec<MissingRecording>) {
    let present: HashSet<&str> = files.iter().filter_map(|name| name.to_str()).collect();
    let id_by_name: HashMap<String, String> = audio_rows
        .iter()
        .map(|(id, _)| (audio_store::audio_file_name_for(id), id.clone()))
        .collect();
    let mut missing = Vec::new();
    for (id, audio_path) in audio_rows {
        let name = audio_store::audio_file_name_for(id);
        if !present.contains(name.as_str()) || !super::is_safe_component(&name) {
            missing.push(MissingRecording {
                transcription_id: id.clone(),
                expected_file: Some(
                    Path::new(audio_path)
                        .file_name()
                        .and_then(std::ffi::OsStr::to_str)
                        .unwrap_or("recording.wav")
                        .to_string(),
                ),
            });
        }
    }
    let entries = files
        .iter()
        .filter_map(|name| {
            let name = name.to_str()?;
            let supported = Path::new(name)
                .extension()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|extension| extension.eq_ignore_ascii_case("wav"));
            if !supported || !super::is_safe_component(name) {
                return None;
            }
            Some(PlannedEntry {
                entry_path: format!("{RECORDINGS_PREFIX}{name}"),
                source: EntrySource::ManagedAudio(OsString::from(name)),
                compress: false,
                recording_id: id_by_name.get(name).cloned(),
            })
        })
        .collect();
    (entries, missing)
}

fn collect_recordings(
    app: &AppHandle,
    audio_rows: &[(String, String)],
) -> BackupResult<(Vec<PlannedEntry>, Vec<MissingRecording>)> {
    let managed = audio_store::open_managed_audio_dir(app)
        .map_err(|error| io_context("Could not open the managed recordings folder", error))?;
    let files = audio_store::list_regular_files(&managed)
        .map_err(|error| io_context("Could not list the managed recordings", error))?;
    let (entries, missing) = plan_recordings(&files, audio_rows);
    for entry in &entries {
        if let EntrySource::ManagedAudio(name) = &entry.source {
            audio_store::open_managed_file_for_read(&managed, name)
                .map_err(|error| io_context("Could not read a managed recording", error))?;
        }
    }
    Ok((entries, missing))
}

fn display_asset_name(relative: &Path) -> String {
    relative
        .to_string_lossy()
        .chars()
        .map(|character| {
            if character.is_control() {
                '?'
            } else {
                character
            }
        })
        .collect()
}

fn collect_assets(app: &AppHandle, warnings: &mut Vec<String>) -> BackupResult<Vec<PlannedEntry>> {
    let repo = StorageRepo::new(app)
        .map_err(|error| io_context("Could not open the managed assets folder", error))?;
    let files = repo
        .list_files()
        .map_err(|error| io_context("Could not list the managed assets", error))?;
    let mut entries = Vec::new();
    let mut skipped = Vec::new();
    for relative in files {
        let Some(relative_str) = relative.to_str() else {
            skipped.push(display_asset_name(&relative));
            continue;
        };
        let Some(normalized) = normalized_asset_path(relative_str) else {
            skipped.push(display_asset_name(&relative));
            continue;
        };
        let entry_path = format!("{ASSETS_PREFIX}{normalized}");
        entries.push(PlannedEntry {
            entry_path,
            source: EntrySource::ManagedStorage(relative),
            compress: true,
            recording_id: None,
        });
    }
    if !skipped.is_empty() {
        let sample = skipped
            .iter()
            .take(5)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        let remainder = skipped.len().saturating_sub(5);
        let suffix = if remainder > 0 {
            format!(" and {remainder} more")
        } else {
            String::new()
        };
        warnings.push(format!(
            "{} managed asset(s) were left out because their names cannot be included in a portable backup: {sample}{suffix}.",
            skipped.len()
        ));
    }
    Ok(entries)
}

fn collect_models(app: &AppHandle) -> BackupResult<Vec<PlannedEntry>> {
    paths::migrate_legacy_models(app)
        .map_err(|error| io_context("Could not migrate the legacy models folder", error))?;
    let root = paths::models_dir_path(app)
        .map_err(|error| io_context("Could not resolve the models folder", error))?;
    let parent = root
        .parent()
        .ok_or_else(|| BackupError::Io("The models folder has no parent folder.".to_string()))?;
    let parent_dir = cap_std::fs::Dir::open_ambient_dir(parent, cap_std::ambient_authority())
        .map_err(|error| io_context("Could not open the models parent folder", error))?;
    let models_dir =
        match audio_store::open_dir_no_follow(&parent_dir, root.file_name().unwrap_or_default()) {
            Ok(dir) => dir,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(io_context("Could not open the models folder", error)),
        };
    let mut entries = Vec::new();
    for entry in models_dir
        .entries()
        .map_err(|error| io_context("Could not list the models folder", error))?
    {
        let entry = entry.map_err(|error| io_context("Could not list the models folder", error))?;
        let file_type = entry
            .file_type()
            .map_err(|error| io_context("Could not inspect a model file", error))?;
        if !file_type.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !super::is_safe_component(&name) {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".download") || lower.ends_with(".part") || lower.ends_with(".tmp") {
            continue;
        }
        let file = audio_store::open_file_no_follow(&models_dir, &name)
            .map_err(|error| io_context("Could not read a model file", error))?;
        let size = file
            .metadata()
            .map_err(|error| io_context("Could not inspect a model file", error))?
            .len();
        entries.push(PlannedEntry {
            entry_path: format!("{MODELS_PREFIX}{name}"),
            source: EntrySource::FileHandle { file, size },
            compress: false,
            recording_id: None,
        });
    }
    Ok(entries)
}

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn temporary_destination(destination: &Path) -> BackupResult<PathBuf> {
    let parent = destination.parent().ok_or_else(|| {
        BackupError::InvalidInput("The backup destination has no parent folder.".to_string())
    })?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(
        ".mausvoice-backup-{}-{stamp}-{sequence}.part",
        std::process::id()
    )))
}

#[cfg(not(target_os = "windows"))]
#[cfg(test)]
mod tests {
    use super::{
        display_asset_name, folded_entry_key, normalize_destination, normalized_asset_path,
        plan_recordings, recording_record_for, temporary_destination,
        validate_portable_entry_names, EntrySource, PlannedEntry, RECORDINGS_PREFIX,
    };
    use crate::system::audio_store::audio_file_name_for;
    use crate::system::backup::{replace_file, BackupError};
    use std::ffi::OsString;

    #[test]
    fn temporary_name_does_not_reuse_the_destination_basename() {
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join(format!("{}.mvbackup", "a".repeat(250)));
        let temporary = temporary_destination(&destination).unwrap();
        assert_eq!(temporary.parent(), Some(dir.path()));
        let name = temporary.file_name().unwrap().to_string_lossy();
        assert!(name.len() < 100, "{name}");
    }

    #[test]
    fn rejects_a_file_that_also_appears_as_a_folder() {
        let entries = vec![
            PlannedEntry {
                entry_path: "assets/Theme".to_string(),
                source: EntrySource::Bytes(Vec::new()),
                compress: false,
                recording_id: None,
            },
            PlannedEntry {
                entry_path: "assets/theme/logo.png".to_string(),
                source: EntrySource::Bytes(Vec::new()),
                compress: false,
                recording_id: None,
            },
        ];
        match validate_portable_entry_names(&entries) {
            Err(BackupError::Unsupported(message)) => {
                assert!(message.contains("file and a folder"), "{message}");
                assert!(message.contains("assets/Theme"), "{message}");
                assert!(message.contains("assets/theme/logo.png"), "{message}");
            }
            Err(other) => panic!("expected a portable-name rejection, got {other:?}"),
            Ok(()) => panic!("expected a portable-name rejection"),
        }
    }

    #[test]
    fn rejects_two_files_that_differ_only_by_case() {
        let entries = vec![
            PlannedEntry {
                entry_path: "assets/Editor.png".to_string(),
                source: EntrySource::Bytes(Vec::new()),
                compress: false,
                recording_id: None,
            },
            PlannedEntry {
                entry_path: "assets/editor.png".to_string(),
                source: EntrySource::Bytes(Vec::new()),
                compress: false,
                recording_id: None,
            },
        ];
        match validate_portable_entry_names(&entries) {
            Err(BackupError::Unsupported(message)) => {
                assert!(message.contains("Two files"), "{message}");
                assert!(message.contains("assets/Editor.png"), "{message}");
                assert!(message.contains("assets/editor.png"), "{message}");
            }
            other => panic!("expected a portable-name rejection, got {other:?}"),
        }
    }

    #[test]
    fn skipped_asset_names_stay_identifiable() {
        assert_eq!(
            display_asset_name(std::path::Path::new("notes\n2025.png")),
            "notes?2025.png"
        );
    }

    #[test]
    fn unreferenced_recordings_are_preserved_without_a_transcription_id() {
        let kept = audio_file_name_for("kept-id");
        let files = vec![OsString::from(&kept), OsString::from("orphan.wav")];
        let rows = vec![("kept-id".to_string(), "/tmp/kept.wav".to_string())];

        let (entries, missing) = plan_recordings(&files, &rows);

        assert!(missing.is_empty());
        assert_eq!(entries.len(), 2);
        let kept_entry = entries
            .iter()
            .find(|entry| entry.entry_path == format!("{RECORDINGS_PREFIX}{kept}"))
            .expect("the referenced recording is planned");
        assert_eq!(kept_entry.recording_id.as_deref(), Some("kept-id"));
        let orphan = entries
            .iter()
            .find(|entry| entry.entry_path == format!("{RECORDINGS_PREFIX}orphan.wav"))
            .expect("the unreferenced recording is planned");
        assert_eq!(orphan.recording_id, None);
    }

    #[test]
    fn unsupported_files_in_the_recordings_folder_are_not_planned() {
        let files = vec![OsString::from("orphan.wav"), OsString::from("notes.txt")];

        let (entries, _) = plan_recordings(&files, &[]);

        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].entry_path,
            format!("{RECORDINGS_PREFIX}orphan.wav")
        );
    }

    #[test]
    fn orphan_recording_entries_are_listed_in_the_manifest() {
        let entry = PlannedEntry {
            entry_path: format!("{RECORDINGS_PREFIX}orphan.wav"),
            source: EntrySource::ManagedAudio(OsString::from("orphan.wav")),
            compress: false,
            recording_id: None,
        };

        let record = recording_record_for(&entry, 12, "abc".to_string())
            .expect("a recording entry becomes a manifest record");

        assert_eq!(record.transcription_id, None);
        assert_eq!(record.entry, entry.entry_path);
        assert_eq!(record.size, 12);
        assert_eq!(record.sha256, "abc");
    }

    #[test]
    fn non_recording_entries_are_not_listed_as_recordings() {
        let entry = PlannedEntry {
            entry_path: "assets/logo.png".to_string(),
            source: EntrySource::Bytes(Vec::new()),
            compress: true,
            recording_id: None,
        };

        assert!(recording_record_for(&entry, 1, "abc".to_string()).is_none());
    }

    #[test]
    fn missing_referenced_recordings_are_still_reported() {
        let rows = vec![("missing-id".to_string(), "/tmp/missing.wav".to_string())];

        let (entries, missing) = plan_recordings(&[], &rows);

        assert!(entries.is_empty());
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].transcription_id, "missing-id");
        assert_eq!(missing[0].expected_file.as_deref(), Some("missing.wav"));
    }

    #[cfg(unix)]
    #[test]
    fn skipped_non_utf8_asset_names_keep_their_context() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let name = std::path::Path::new(OsStr::from_bytes(b"caf\xff.png"));
        assert_eq!(display_asset_name(name), "caf\u{fffd}.png");
    }

    #[test]
    fn destination_gains_the_backup_extension_when_missing() {
        let dir = tempfile::tempdir().unwrap();
        let path = normalize_destination(&dir.path().join("profile").to_string_lossy()).unwrap();
        assert_eq!(
            path.extension().and_then(|value| value.to_str()),
            Some("mvbackup")
        );
        assert_eq!(path.parent(), Some(dir.path()));
    }

    #[test]
    fn destination_keeps_an_existing_backup_extension_in_any_case() {
        let dir = tempfile::tempdir().unwrap();
        let path =
            normalize_destination(&dir.path().join("profile.MVBACKUP").to_string_lossy()).unwrap();
        assert_eq!(
            path.file_name().and_then(|value| value.to_str()),
            Some("profile.MVBACKUP")
        );
    }

    #[test]
    fn destination_rejects_an_empty_path_a_missing_folder_and_a_folder_target() {
        let dir = tempfile::tempdir().unwrap();
        assert!(normalize_destination("").is_err());
        assert!(normalize_destination(
            &dir.path().join("missing").join("profile").to_string_lossy()
        )
        .is_err());
        let folder = dir.path().join("folder.mvbackup");
        std::fs::create_dir(&folder).unwrap();
        assert!(normalize_destination(&folder.to_string_lossy()).is_err());
    }

    #[test]
    fn folded_entry_key_matches_canonical_accent_forms() {
        assert_eq!(
            folded_entry_key("assets/caf\u{e9}.png"),
            folded_entry_key("assets/cafe\u{301}.png")
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_asset_name_with_a_backslash_is_rejected_not_rewritten() {
        assert_eq!(normalized_asset_path("a\\b.png"), None);
    }

    #[test]
    fn replace_file_swaps_the_existing_backup() {
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join("profile.mvbackup");
        let temp = dir.path().join("profile.mvbackup.part");
        std::fs::write(&destination, b"old").unwrap();
        std::fs::write(&temp, b"new").unwrap();
        replace_file(&temp, &destination, "Could not publish the backup file").unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"new");
        assert!(!temp.exists());
    }
}
