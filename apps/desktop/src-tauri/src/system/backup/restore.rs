use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::{
    emit_progress, io_context, operation_id, BackupCountsView, BackupError, BackupManifest,
    BackupOperationState, BackupPreview, BackupRestoreResult, BackupResult, PortableCredentials,
    StagingDir, CREDENTIALS_ENTRY, DATABASE_ENTRY, FRONTEND_STATE_ENTRY, FRONTEND_STORAGE_ENTRY,
    MAX_ARCHIVE_BYTES, MAX_FRONTEND_BYTES, RECORDINGS_PREFIX,
};
use crate::db::local_data_write_gate;
use crate::db::open::open_app_database_readonly_verified;
use crate::state::OptionKeyDatabase;
use crate::system::audio_store;
use crate::system::crypto::{protect_api_key, provider_allows_empty_key};
use crate::system::paths;
use crate::system::storage_repo::StorageRepo;

pub async fn inspect_backup(
    app: &AppHandle,
    state: &'static BackupOperationState,
    archive: &str,
    password: &str,
) -> BackupResult<BackupPreview> {
    let _guard = state.begin("inspect")?;
    if password.is_empty() {
        return Err(BackupError::InvalidInput(
            "Enter the password for this backup.".to_string(),
        ));
    }
    super::validate_password(password)?;
    let operation = operation_id(state);
    let metadata = tokio::fs::metadata(archive)
        .await
        .map_err(|error| io_context("Could not open the selected backup", error))?;
    let staging = StagingDir::create(app, "backup-inspect")?;
    let (_zip_path, manifest, archive_sha256) = decrypt_archive(
        app,
        &staging,
        Path::new(archive),
        password,
        state,
        &operation,
    )?;
    preview_from_manifest(&manifest, &metadata, archive_sha256)
}

fn preview_from_manifest(
    manifest: &BackupManifest,
    metadata: &std::fs::Metadata,
    archive_sha256: String,
) -> BackupResult<BackupPreview> {
    let mut warnings = Vec::new();
    let has_entry = |path: &str| manifest.entries.iter().any(|entry| entry.path == path);
    if !manifest.included.database || !has_entry(DATABASE_ENTRY) {
        warnings
            .push("This backup does not contain a database and cannot be restored.".to_string());
    }
    if manifest.included.credentials && !has_entry(CREDENTIALS_ENTRY) {
        warnings.push("This backup says it contains stored keys, but none were found.".to_string());
    }
    if manifest.included.frontend
        && !has_entry(FRONTEND_STATE_ENTRY)
        && !has_entry(FRONTEND_STORAGE_ENTRY)
    {
        warnings.push("This backup says it contains settings, but none were found.".to_string());
    }
    match manifest.missing_recordings.len() {
        0 => {}
        1 => warnings.push("1 recording was missing when this backup was created.".to_string()),
        missing => warnings.push(format!(
            "{missing} recordings were missing when this backup was created."
        )),
    }
    if manifest.database.integrity != "ok" {
        warnings.push(
            "The database in this backup did not report a clean integrity check.".to_string(),
        );
    }
    let latest_schema = crate::db::migrations()
        .into_iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0);
    if manifest.database.schema_version > latest_schema {
        warnings.push(
            "This backup was created by a newer version of mausVoice. Update the app before restoring it."
                .to_string(),
        );
    }
    let issues: Vec<String> = manifest
        .credential_issues
        .iter()
        .map(|issue| format!("{} ({}): {}", issue.name, issue.provider, issue.reason))
        .collect();
    Ok(BackupPreview {
        format_version: manifest.format_version,
        app_version: manifest.app_version.clone(),
        source_platform: manifest.source_platform.clone(),
        created_at: manifest.created_at.clone(),
        included: super::BackupIncludedView {
            database: manifest.included.database,
            frontend: manifest.included.frontend,
            recordings: manifest.included.recordings,
            assets: manifest.included.assets,
            models: manifest.included.models,
            credentials: manifest.included.credentials,
        },
        counts: BackupCountsView::from(&manifest.counts),
        database_schema_version: manifest.database.schema_version,
        database_schema_supported: manifest.database.schema_version <= latest_schema,
        archive_size_bytes: metadata.len(),
        archive_modified_ms: metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0),
        archive_sha256,
        compatibility_warnings: warnings,
        credential_issues: issues,
    })
}

async fn discard_copy(target: tokio::fs::File, target_path: &Path) {
    drop(target);
    let _ = tokio::fs::remove_file(target_path).await;
}

async fn copy_archive_with_limit(
    source_path: &Path,
    target_path: &Path,
    limit: u64,
    state: &BackupOperationState,
) -> BackupResult<String> {
    let mut source = tokio::fs::File::open(source_path)
        .await
        .map_err(|error| io_context("Could not open the selected backup", error))?;
    let mut target = tokio::fs::File::create(target_path)
        .await
        .map_err(|error| io_context("Could not copy the selected backup", error))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    let mut copied = 0u64;
    loop {
        if let Err(error) = state.check_cancelled() {
            discard_copy(target, target_path).await;
            return Err(error);
        }
        let read = source
            .read(&mut buffer)
            .await
            .map_err(|error| io_context("Could not copy the selected backup", error))?;
        if read == 0 {
            break;
        }
        copied = copied.saturating_add(read as u64);
        if copied > limit {
            discard_copy(target, target_path).await;
            return Err(BackupError::Unsupported(
                "The selected backup is larger than this version of mausVoice supports."
                    .to_string(),
            ));
        }
        hasher.update(&buffer[..read]);
        target
            .write_all(&buffer[..read])
            .await
            .map_err(|error| io_context("Could not copy the selected backup", error))?;
    }
    target
        .sync_all()
        .await
        .map_err(|error| io_context("Could not flush the copied backup", error))?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn validate_archive_file(is_file: bool, len: u64) -> BackupResult<()> {
    if !is_file {
        return Err(BackupError::InvalidInput(
            "The selected backup is not a file.".to_string(),
        ));
    }
    if len > MAX_ARCHIVE_BYTES {
        return Err(BackupError::Unsupported(
            "The selected backup is larger than this version of mausVoice supports.".to_string(),
        ));
    }
    Ok(())
}

fn decrypt_archive(
    app: &AppHandle,
    staging: &StagingDir,
    archive: &Path,
    password: &str,
    state: &'static BackupOperationState,
    operation: &str,
) -> BackupResult<(PathBuf, BackupManifest, String)> {
    let metadata = std::fs::metadata(archive)
        .map_err(|error| io_context("Could not open the selected backup", error))?;
    validate_archive_file(metadata.is_file(), metadata.len())?;
    emit_progress(app, operation, "decrypting", 0, metadata.len());
    let zip_path = staging.path().join("payload.zip");
    let cancelled = || state.check_cancelled().is_err();
    let mut report = |processed: u64, _total: u64| {
        emit_progress(app, operation, "decrypting", processed, metadata.len())
    };
    let archive_sha256 = super::archive::decrypt_file(
        archive,
        &zip_path,
        password,
        metadata.len(),
        &cancelled,
        &mut report,
    )?;

    emit_progress(app, operation, "validating", 0, metadata.len());
    let manifest = super::archive::read_manifest(&zip_path)?;
    Ok((zip_path, manifest, archive_sha256))
}

fn decrypt_and_extract(
    app: &AppHandle,
    staging: &StagingDir,
    archive: &Path,
    password: &str,
    state: &'static BackupOperationState,
    operation: &str,
) -> BackupResult<(
    BackupManifest,
    PortableCredentials,
    Option<String>,
    Option<String>,
)> {
    let (zip_path, manifest, _) =
        decrypt_archive(app, staging, archive, password, state, operation)?;
    if !manifest.included.database {
        return Err(BackupError::Unsupported(
            "This backup does not contain a database.".to_string(),
        ));
    }
    let payload = staging.path().join("payload");
    std::fs::create_dir_all(&payload)
        .map_err(|error| io_context("Could not prepare the restore staging area", error))?;
    let cancelled = || state.check_cancelled().is_err();
    let mut report =
        |processed: u64, total: u64| emit_progress(app, operation, "validating", processed, total);
    super::archive::extract_verified(&zip_path, &payload, &manifest, &cancelled, &mut report)?;
    let _ = std::fs::remove_file(&zip_path);

    let credentials = if manifest.included.credentials {
        let raw =
            super::archive::read_staged_text(&payload, CREDENTIALS_ENTRY, MAX_FRONTEND_BYTES)?
                .ok_or_else(|| {
                    BackupError::Unsupported(
                        "This backup says it contains credentials, but none were found."
                            .to_string(),
                    )
                })?;
        let parsed = serde_json::from_str::<PortableCredentials>(&raw).map_err(|_| {
            BackupError::Unsupported(
                "The portable credentials in this backup are not valid.".to_string(),
            )
        })?;
        if parsed.version != 1 {
            return Err(BackupError::Unsupported(
                "This backup uses a credential format this version of mausVoice does not support."
                    .to_string(),
            ));
        }
        parsed
    } else {
        PortableCredentials {
            version: 1,
            credentials: Vec::new(),
            unrecoverable: Vec::new(),
        }
    };
    let (frontend_state, application_storage) = if manifest.included.frontend {
        (
            read_frontend_payload(&payload, FRONTEND_STATE_ENTRY)?,
            read_frontend_payload(&payload, FRONTEND_STORAGE_ENTRY)?,
        )
    } else {
        (None, None)
    };
    if manifest.included.frontend && frontend_state.is_none() && application_storage.is_none() {
        return Err(BackupError::Unsupported(
            "This backup says it contains settings, but none were found.".to_string(),
        ));
    }
    validate_recording_manifest(&manifest)?;
    Ok((manifest, credentials, frontend_state, application_storage))
}

fn validate_recording_manifest(manifest: &BackupManifest) -> BackupResult<()> {
    let entries: HashSet<&str> = manifest
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .collect();
    let mut names: HashSet<&str> = HashSet::new();
    let mut ids: HashSet<&str> = HashSet::new();
    for recording in &manifest.recordings {
        let Some(name) = recording
            .entry
            .strip_prefix(RECORDINGS_PREFIX)
            .filter(|name| super::is_safe_component(name))
        else {
            return Err(BackupError::Unsupported(
                "The archive contains a recording with an invalid file name.".to_string(),
            ));
        };
        if !entries.contains(recording.entry.as_str()) {
            return Err(BackupError::Unsupported(
                "The archive lists a recording that it does not contain.".to_string(),
            ));
        }
        if !names.insert(name) {
            return Err(BackupError::Unsupported(
                "The archive lists the same recording file twice.".to_string(),
            ));
        }
        if let Some(id) = &recording.transcription_id {
            if name != audio_store::audio_file_name_for(id) {
                return Err(BackupError::Unsupported(
                    "A recording in this backup does not match its transcription.".to_string(),
                ));
            }
            if !ids.insert(id.as_str()) {
                return Err(BackupError::Unsupported(
                    "The archive lists the same recording twice.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

fn ensure_archive_matches_inspection(
    metadata: &std::fs::Metadata,
    expected_size: Option<u64>,
    expected_modified_ms: Option<u64>,
) -> BackupResult<()> {
    if expected_size.is_none() && expected_modified_ms.is_none() {
        return Ok(());
    }
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let modified_mismatch = match (expected_modified_ms, modified_ms) {
        (Some(expected), actual) if expected != 0 && actual != 0 => expected != actual,
        _ => false,
    };
    if expected_size.is_some_and(|size| size != metadata.len()) || modified_mismatch {
        return Err(BackupError::InvalidInput(
            "The selected backup changed after it was inspected. Inspect it again before restoring."
                .to_string(),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn restore_backup(
    app: AppHandle,
    database: OptionKeyDatabase,
    state: &'static BackupOperationState,
    recorder: std::sync::Arc<dyn crate::platform::Recorder>,
    archive: String,
    password: String,
    expected_archive_size: Option<u64>,
    expected_archive_modified_ms: Option<u64>,
    expected_archive_sha256: Option<String>,
) -> BackupResult<BackupRestoreResult> {
    let _guard = state.begin("restore")?;
    // A receipt from an earlier rollback must not be applied to this restore.
    take_restore_rolled_back(&app)?;
    // A recording admitted between the command's pre-check and this gate would
    // write into folders the restore is about to replace.
    if recorder.is_recording() {
        return Err(BackupError::Busy(
            "Stop the current recording before restoring a backup.".to_string(),
        ));
    }
    let metadata = tokio::fs::metadata(&archive)
        .await
        .map_err(|error| io_context("Could not open the selected backup", error))?;
    validate_archive_file(metadata.is_file(), metadata.len())?;
    ensure_archive_matches_inspection(
        &metadata,
        expected_archive_size,
        expected_archive_modified_ms,
    )?;
    if password.is_empty() {
        return Err(BackupError::InvalidInput(
            "Enter the password for this backup.".to_string(),
        ));
    }
    super::validate_password(&password)?;
    if crate::system::local_data_clear_marker::is_pending(&app)
        .map_err(|error| io_context("Could not inspect the pending local-data clear", error))?
    {
        return Err(BackupError::Busy(
            "Finish the pending local-data clear before restoring a backup.".to_string(),
        ));
    }
    if has_pending_restore(&app)? {
        return Err(BackupError::Busy(
            "A restored profile is still waiting to finish. Restart mausVoice before restoring again."
                .to_string(),
        ));
    }
    let operation = operation_id(state);
    let staging = StagingDir::create(&app, "backup-restore")?;
    let archive_snapshot = staging.path().join("source.mvbackup");
    let archive_sha256 = copy_archive_with_limit(
        Path::new(&archive),
        &archive_snapshot,
        MAX_ARCHIVE_BYTES,
        state,
    )
    .await?;
    if let Some(expected) = expected_archive_sha256.as_deref() {
        if !archive_sha256.eq_ignore_ascii_case(expected) {
            let _ = tokio::fs::remove_file(&archive_snapshot).await;
            return Err(BackupError::InvalidInput(
                "The selected backup changed after it was inspected. Inspect it again before restoring."
                    .to_string(),
            ));
        }
    }
    let (manifest, credentials, frontend_state, application_storage) = decrypt_and_extract(
        &app,
        &staging,
        &archive_snapshot,
        &password,
        state,
        &operation,
    )?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    ensure_archive_outside_replaced_folders(&app_data, Path::new(&archive), &manifest.included)?;
    let payload = staging.path().join("payload");
    let staged_db = payload.join(DATABASE_ENTRY);

    emit_progress(&app, &operation, "validating", 0, 0);
    let verification_pool = open_app_database_readonly_verified(&staged_db)
        .await
        .map_err(|error| {
            BackupError::Unsupported(format!(
                "The database in this backup cannot be restored by this version of mausVoice: {}",
                error.message()
            ))
        })?;
    verification_pool.close().await;
    state.check_cancelled()?;

    let gate = local_data_write_gate::begin_local_data_restore()
        .await
        .map_err(|error| BackupError::Busy(error.to_string()))?;

    if let Err(error) = state.check_cancelled() {
        gate.finish();
        return Err(error);
    }
    // A recording can start while the archive is decrypted, before the gate
    // blocks new writes. Refuse it once the gate is held instead of letting it
    // write into folders this restore replaces.
    if recorder.is_recording() {
        gate.finish();
        return Err(BackupError::Busy(
            "Stop the current recording before restoring a backup.".to_string(),
        ));
    }
    let recovery_dir = match recovery_directory(&app) {
        Ok(path) => path,
        Err(error) => {
            gate.finish();
            return Err(error);
        }
    };
    close_transient_windows(&app);
    let outcome = perform_restore(
        app.clone(),
        database.clone(),
        payload,
        manifest,
        credentials,
        frontend_state,
        application_storage,
        recovery_dir.clone(),
        state,
        operation.clone(),
    )
    .await;

    // A cancel can land after the last check inside perform_restore. Recheck
    // it, then close the cancellation window before the profile is handed to
    // the frontend so an accepted cancel cannot race the commit.
    let outcome = match outcome {
        Ok(result) => match state.check_cancelled().and_then(|_| state.begin_commit()) {
            Ok(()) => Ok(result),
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };

    match outcome {
        Ok(result) => {
            gate.hold_for_frontend();
            Ok(result)
        }
        Err(error) => {
            // No marker means the restore stopped before it wrote the recovery
            // marker, which it does only after a complete snapshot and before
            // any live file changes. A partial snapshot is not a rollback
            // source, so clean it up and leave the live profile untouched.
            let marker_present = match load_restore_marker(&app) {
                Ok(marker) => marker.is_some(),
                Err(_) => true,
            };
            if !marker_present {
                gate.finish();
                let _ = tokio::fs::remove_dir_all(&recovery_dir).await;
                return Err(error);
            }
            if !recovery_dir.join("profile.sqlite").is_file() {
                // Keep writes blocked and mark the restore failed: a marker
                // with no recovery snapshot means the live profile may be
                // partly replaced, and only a later recovery can reopen it.
                let _ = write_restore_marker(&app, &recovery_dir, RESTORE_PHASE_FAILED);
                gate.hold_for_frontend();
                return Err(BackupError::Io(format!(
                    "{error} Automatic rollback also failed because the recovery snapshot is missing. Restart mausVoice to run recovery."
                )));
            }
            let rolled_back =
                rollback_restore(app.clone(), database.clone(), recovery_dir.clone()).await;
            if rolled_back {
                gate.finish();
                Err(BackupError::Io(format!(
                    "{error} Your previous profile was restored."
                )))
            } else {
                let _ = write_restore_marker(&app, &recovery_dir, RESTORE_PHASE_FAILED);
                gate.hold_for_frontend();
                Err(BackupError::Io(format!(
                    "{error} Automatic rollback also failed. A recovery copy of the previous profile is in {}.",
                    recovery_dir.display()
                )))
            }
        }
    }
}

/// Undo a native restore that the frontend could not finish. The recovery
/// snapshot is put back before writes reopen, so the previous profile is
/// consistent with the browser state the frontend kept.
pub async fn abort_restore(app: &AppHandle, database: &OptionKeyDatabase) -> BackupResult<()> {
    let Some(marker) = load_restore_marker(app)? else {
        if crate::db::local_data_write_gate::is_local_data_restore_pending() {
            return Err(BackupError::Io(
                "The restored profile is waiting to be completed, but its recovery marker is missing. Restart mausVoice.".to_string(),
            ));
        }
        return Ok(());
    };
    if marker.phase != RESTORE_PHASE_PREPARED && marker.phase != RESTORE_PHASE_FAILED {
        return Err(BackupError::Unsupported(
            "The restore already reached its commit point.".to_string(),
        ));
    }
    let recovery = recovery_dir_from_marker(app, &marker)?;
    if !rollback_restore(app.clone(), database.clone(), recovery.clone()).await {
        return Err(BackupError::Io(format!(
            "The previous profile could not be restored automatically. A recovery copy is in {}.",
            recovery.display()
        )));
    }
    local_data_write_gate::complete_local_data_restore()
        .await
        .map_err(|error| BackupError::Busy(error.to_string()))
}

/// Remove the rollback receipt only after the renderer durably recorded or
/// restored its browser state. Consuming it during recovery loses the only
/// signal that the native profile was rolled back if the WebView stops first.
pub fn acknowledge_restore_rollback(app: &AppHandle) -> BackupResult<()> {
    let _ = take_restore_rolled_back(app)?;
    Ok(())
}

/// Finish a restore whose frontend disappeared before it could commit. A
/// prepared marker rolls the native profile back. An applied marker keeps the
/// new profile and reopens writes. A reloaded WebView uses this instead of
/// waiting for a full app restart.
pub async fn recover_pending_restore(
    app: &AppHandle,
    database: &OptionKeyDatabase,
    state: &'static BackupOperationState,
) -> BackupResult<String> {
    let _guard = state.begin("recover")?;
    let Some(marker) = load_restore_marker(app)? else {
        if crate::db::local_data_write_gate::is_local_data_restore_pending() {
            return Err(BackupError::Io(
                "The restored profile is waiting to be completed, but its recovery marker is missing. Restart mausVoice.".to_string(),
            ));
        }
        if restore_rolled_back_path(app)?.exists() {
            return Ok("rolled-back".to_string());
        }
        return Ok("none".to_string());
    };
    match marker.phase.as_str() {
        RESTORE_PHASE_APPLIED => {
            complete_restore(app).await?;
            Ok("completed".to_string())
        }
        RESTORE_PHASE_PREPARED | RESTORE_PHASE_FAILED => {
            abort_restore(app, database).await?;
            Ok("rolled-back".to_string())
        }
        _ => Err(BackupError::Unsupported(
            "The restore marker has an unknown phase.".to_string(),
        )),
    }
}

/// Record that the browser state is in place. A crash after this point keeps
/// the restored profile on the next start instead of rolling it back.
pub fn mark_restore_applied(app: &AppHandle) -> BackupResult<()> {
    let marker = load_restore_marker(app)?.ok_or_else(|| {
        BackupError::Io("No restored profile is waiting to be completed.".to_string())
    })?;
    if marker.phase == RESTORE_PHASE_APPLIED {
        return Ok(());
    }
    if marker.phase == RESTORE_PHASE_FAILED {
        return Err(BackupError::Unsupported(
            "The restore did not complete. Restart mausVoice to recover the previous profile."
                .to_string(),
        ));
    }
    if marker.phase != RESTORE_PHASE_PREPARED {
        return Err(BackupError::Unsupported(
            "The restore marker has an unknown phase.".to_string(),
        ));
    }
    let recovery = recovery_dir_from_marker(app, &marker)?;
    write_restore_marker(app, &recovery, RESTORE_PHASE_APPLIED)
}

pub async fn complete_restore(app: &AppHandle) -> BackupResult<()> {
    let marker = load_restore_marker(app)?.ok_or_else(|| {
        BackupError::Io("No restored profile is waiting to be completed.".to_string())
    })?;
    let recovery = recovery_dir_from_marker(app, &marker)?;
    if marker.phase == RESTORE_PHASE_FAILED {
        return Err(BackupError::Unsupported(
            "The restore did not complete. Restart mausVoice to recover the previous profile."
                .to_string(),
        ));
    }
    if marker.phase == RESTORE_PHASE_PREPARED {
        write_restore_marker(app, &recovery, RESTORE_PHASE_APPLIED)?;
    } else if marker.phase != RESTORE_PHASE_APPLIED {
        return Err(BackupError::Unsupported(
            "The restore marker has an unknown phase.".to_string(),
        ));
    }
    if crate::db::local_data_write_gate::is_local_data_restore_pending() {
        local_data_write_gate::complete_local_data_restore()
            .await
            .map_err(|error| BackupError::Busy(error.to_string()))?;
    }
    let _ = tokio::fs::remove_dir_all(&recovery).await;
    remove_restore_marker(app)?;
    Ok(())
}

fn close_transient_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(crate::state::FLOATING_WINDOW_LABEL_PREFIX) {
            let _ = window.close();
        }
    }
}

const RESTORE_MARKER_FILE: &str = "backup-restore-marker.json";
const RESTORE_ROLLED_BACK_FILE: &str = "backup-restore-rolled-back";
const RESTORE_PHASE_PREPARED: &str = "prepared";
const RESTORE_PHASE_APPLIED: &str = "applied";
const RESTORE_PHASE_FAILED: &str = "failed";

#[derive(serde::Serialize, serde::Deserialize)]
struct RestoreMarker {
    recovery_dir: String,
    phase: String,
}

fn restore_marker_path(app: &AppHandle) -> BackupResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    Ok(app_data.join(RESTORE_MARKER_FILE))
}

fn restore_rolled_back_path(app: &AppHandle) -> BackupResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    Ok(app_data.join(RESTORE_ROLLED_BACK_FILE))
}

fn record_restore_rolled_back_at(path: &Path) -> BackupResult<()> {
    let temp = path.with_extension("tmp");
    {
        let mut file = File::create(&temp)
            .map_err(|error| io_context("Could not record the restore rollback", error))?;
        file.write_all(b"rolled-back")
            .map_err(|error| io_context("Could not record the restore rollback", error))?;
        file.sync_all()
            .map_err(|error| io_context("Could not flush the restore rollback", error))?;
    }
    super::replace_file(&temp, path, "Could not record the restore rollback")?;
    super::sync_parent_dir(path)
}

fn record_restore_rolled_back(app: &AppHandle) -> BackupResult<()> {
    record_restore_rolled_back_at(&restore_rolled_back_path(app)?)
}

fn take_restore_rolled_back_at(path: &Path) -> BackupResult<bool> {
    match std::fs::remove_file(path) {
        Ok(()) => {
            sync_parent_after_unlink(path);
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_context(
            "Could not clear the restore rollback record",
            error,
        )),
    }
}

/// The entry is already gone, so a failed directory sync must not turn a
/// completed state change into a stuck write gate. Retry once; a crash before
/// the retry can replay the marker, and recovery handles that replay.
fn sync_parent_after_unlink(path: &Path) {
    if super::sync_parent_dir(path).is_err() {
        let _ = super::sync_parent_dir(path);
    }
}

fn take_restore_rolled_back(app: &AppHandle) -> BackupResult<bool> {
    take_restore_rolled_back_at(&restore_rolled_back_path(app)?)
}

fn write_restore_marker(app: &AppHandle, recovery_dir: &Path, phase: &str) -> BackupResult<()> {
    let path = restore_marker_path(app)?;
    let temp = path.with_extension("json.tmp");
    let payload = serde_json::to_vec(&RestoreMarker {
        recovery_dir: recovery_dir.to_string_lossy().to_string(),
        phase: phase.to_string(),
    })
    .map_err(|error| BackupError::Io(format!("Could not serialize the restore marker: {error}")))?;
    {
        let mut file = File::create(&temp)
            .map_err(|error| io_context("Could not write the restore marker", error))?;
        file.write_all(&payload)
            .map_err(|error| io_context("Could not write the restore marker", error))?;
        file.sync_all()
            .map_err(|error| io_context("Could not flush the restore marker", error))?;
    }
    super::replace_file(&temp, &path, "Could not replace the restore marker")?;
    super::sync_parent_dir(&path)
}

fn remove_restore_marker(app: &AppHandle) -> BackupResult<()> {
    let path = restore_marker_path(app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => super::sync_parent_dir(&path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_context("Could not clear the restore marker", error)),
    }
}

/// Finish an interrupted profile replacement before the database is opened.
/// A `prepared` or `failed` marker means the native restore did not reach its
/// commit point, so the recovery snapshot is put back. An `applied` marker
/// means the new profile is complete, so only the recovery copy is removed.
fn load_restore_marker(app: &AppHandle) -> BackupResult<Option<RestoreMarker>> {
    let marker_path = restore_marker_path(app)?;
    let raw = match std::fs::read_to_string(&marker_path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_context("Could not read the restore marker", error)),
    };
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|_| BackupError::Io("The restore marker is not valid.".to_string()))
}

pub(crate) fn has_pending_restore(app: &AppHandle) -> BackupResult<bool> {
    Ok(load_restore_marker(app)?.is_some())
}

fn recovery_dir_from_marker(app: &AppHandle, marker: &RestoreMarker) -> BackupResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    let recovery = PathBuf::from(&marker.recovery_dir);
    let root = super::work_subdir_path(&app_data, "recovery");
    let valid_name = recovery
        .file_name()
        .and_then(std::ffi::OsStr::to_str)
        .is_some_and(|name| name.starts_with("recovery-"));
    if recovery.parent() != Some(root.as_path()) || !valid_name {
        return Err(BackupError::Unsupported(
            "The restore marker points outside the recovery folder.".to_string(),
        ));
    }
    Ok(recovery)
}

pub fn recover_interrupted_restore(app: &AppHandle) -> BackupResult<()> {
    let Some(marker) = load_restore_marker(app)? else {
        if let Ok(app_data) = app.path().app_data_dir() {
            cleanup_stale_recovery_dirs(&app_data);
        }
        return Ok(());
    };
    let recovery = recovery_dir_from_marker(app, &marker)?;

    if marker.phase == RESTORE_PHASE_APPLIED {
        let _ = std::fs::remove_dir_all(&recovery);
        let _ = remove_restore_marker(app);
        if let Ok(app_data) = app.path().app_data_dir() {
            cleanup_stale_recovery_dirs(&app_data);
        }
        return Ok(());
    }
    if marker.phase != RESTORE_PHASE_PREPARED && marker.phase != RESTORE_PHASE_FAILED {
        return Err(BackupError::Unsupported(
            "The restore marker has an unknown phase.".to_string(),
        ));
    }

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    let db_path = paths::database_path(app)
        .map_err(|error| io_context("Could not resolve the database path", error))?;
    verify_recovery_snapshot(&recovery.join("profile.sqlite"))?;
    recover_prepared_restore(&app_data, &db_path, &recovery)?;
    record_restore_rolled_back(app)?;
    remove_restore_marker(app)?;
    let _ = std::fs::remove_dir_all(&recovery);
    cleanup_stale_recovery_dirs(&app_data);
    Ok(())
}

/// Without a marker no restore is pending, so any recovery folder is left over
/// from a completed restore whose cleanup was interrupted. It holds plaintext
/// personal data, so it must not linger.
fn cleanup_stale_recovery_dirs(app_data: &Path) {
    super::remove_entries(&super::work_subdir_path(app_data, "recovery"));
}

/// Prove the rollback source opens before startup replaces the live database
/// with it. A corrupt snapshot must fail the launch instead of destroying a
/// profile that might still be readable.
fn verify_recovery_snapshot(path: &Path) -> BackupResult<()> {
    let result = tauri::async_runtime::block_on(async {
        let pool = open_app_database_readonly_verified(path)
            .await
            .map_err(|error| error.message().to_string())?;
        pool.close().await;
        Ok::<(), String>(())
    });
    result.map_err(|message| {
        BackupError::Io(format!("The recovery snapshot cannot be used: {message}"))
    })
}

fn recover_prepared_restore(app_data: &Path, db_path: &Path, recovery: &Path) -> BackupResult<()> {
    let snapshot = recovery.join("profile.sqlite");
    if !snapshot.is_file() {
        return Err(BackupError::Io(
            "An interrupted restore has no recovery snapshot.".to_string(),
        ));
    }
    remove_database_files(db_path)?;
    std::fs::copy(&snapshot, db_path)
        .map_err(|error| io_context("Could not put back the previous database", error))?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(db_path)
        .map_err(|error| io_context("Could not reopen the previous database", error))?;
    file.sync_all()
        .map_err(|error| io_context("Could not flush the previous database", error))?;
    super::sync_parent_dir(db_path)?;
    for name in ["transcription-audio", "storage", "transcription-models"] {
        let absent_marker = recovery.join(format!(".absent-{name}"));
        if !rollback_dir(&recovery.join(name), &app_data.join(name), &absent_marker) {
            return Err(BackupError::Io(format!(
                "Could not put back the previous {name} folder."
            )));
        }
    }
    Ok(())
}

/// A restore moves the managed folders aside and deletes them after the
/// commit. An archive stored inside one of them would be destroyed by the
/// restore that reads it, so refuse before any destructive work starts.
fn ensure_archive_outside_replaced_folders(
    app_data: &Path,
    archive: &Path,
    included: &super::IncludedCategories,
) -> BackupResult<()> {
    let archive = std::fs::canonicalize(archive)
        .map_err(|error| io_context("Could not locate the selected backup", error))?;
    let replaced = [
        (included.recordings, "transcription-audio"),
        (included.assets, "storage"),
        (included.models, "transcription-models"),
    ];
    for (is_included, name) in replaced {
        if !is_included {
            continue;
        }
        let Ok(folder) = std::fs::canonicalize(app_data.join(name)) else {
            continue;
        };
        if path_is_within(&archive, &folder) {
            return Err(BackupError::InvalidInput(
                "Move the selected backup file outside the recordings, assets, and models folders before restoring it."
                    .to_string(),
            ));
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn path_is_within(path: &Path, folder: &Path) -> bool {
    path.starts_with(folder)
}

#[cfg(target_os = "windows")]
fn path_is_within(path: &Path, folder: &Path) -> bool {
    let path = path.to_string_lossy().to_lowercase();
    let folder = folder.to_string_lossy().to_lowercase();
    let folder = folder.trim_end_matches('\\');
    path == folder || path.starts_with(&format!("{folder}\\"))
}

fn recovery_directory(app: &AppHandle) -> BackupResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    let root = super::ensure_work_subdir(&app_data, "recovery")?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let path = root.join(format!("recovery-{}-{stamp}", std::process::id()));
    std::fs::create_dir(&path)
        .map_err(|error| io_context("Could not create a recovery snapshot folder", error))?;
    super::sync_parent_dir(&path)?;
    super::restrict_to_owner(&path)?;
    Ok(path)
}

#[allow(clippy::too_many_arguments)]
async fn perform_restore(
    app: AppHandle,
    database: OptionKeyDatabase,
    payload: PathBuf,
    manifest: BackupManifest,
    credentials: PortableCredentials,
    frontend_state: Option<String>,
    application_storage: Option<String>,
    recovery_dir: PathBuf,
    state: &'static BackupOperationState,
    operation: String,
) -> BackupResult<BackupRestoreResult> {
    state.check_cancelled()?;
    let db_path = paths::database_path(&app)
        .map_err(|error| io_context("Could not resolve the database path", error))?;
    let old_pool = database.pool();
    snapshot_current_database(old_pool.clone(), recovery_dir.join("profile.sqlite")).await?;
    super::sync_parent_dir(&recovery_dir.join("profile.sqlite"))?;
    write_restore_marker(&app, &recovery_dir, RESTORE_PHASE_PREPARED)?;
    old_pool.close().await;

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| io_context("Could not resolve the app data directory", error))?;
    if manifest.included.recordings {
        move_if_exists(
            &app_data.join("transcription-audio"),
            &recovery_dir.join("transcription-audio"),
            &recovery_dir.join(".absent-transcription-audio"),
        )?;
    }
    if manifest.included.assets {
        move_if_exists(
            &app_data.join("storage"),
            &recovery_dir.join("storage"),
            &recovery_dir.join(".absent-storage"),
        )?;
    }
    if manifest.included.models {
        move_if_exists(
            &app_data.join("transcription-models"),
            &recovery_dir.join("transcription-models"),
            &recovery_dir.join(".absent-transcription-models"),
        )?;
    }

    let staged_db = payload.join(DATABASE_ENTRY);
    install_staged_database(&db_path, &staged_db).await?;
    let new_pool = crate::db::open::open_app_database_strict(&db_path)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not open the restored database: {}",
                error.message()
            ))
        })?;
    database.replace_pool(new_pool.clone());

    emit_progress(&app, &operation, "restoring", 0, 0);
    let orphan_recordings = if manifest.included.recordings {
        restore_recordings(
            app.clone(),
            new_pool.clone(),
            payload.clone(),
            &manifest,
            state,
        )
        .await?
    } else {
        0
    };
    restore_assets(&app, &payload, &manifest, state)?;
    if manifest.included.models {
        restore_models(&app, &payload, &manifest, state).await?;
    }
    let (credentials_restored, credential_restore_issues) =
        restore_credentials(new_pool.clone(), &credentials, state).await?;
    state.check_cancelled()?;

    let mut issues = Vec::new();
    let mut seen_issues = HashSet::new();
    for issue in &credentials.unrecoverable {
        let message = format!("{} ({}): {}", issue.name, issue.provider, issue.reason);
        if seen_issues.insert(message.clone()) {
            issues.push(message);
        }
    }
    for message in credential_restore_issues {
        if seen_issues.insert(message.clone()) {
            issues.push(message);
        }
    }
    for issue in &manifest.credential_issues {
        let message = format!("{} ({}): {}", issue.name, issue.provider, issue.reason);
        if seen_issues.insert(message.clone()) {
            issues.push(message);
        }
    }

    Ok(BackupRestoreResult {
        counts: BackupCountsView::from(&manifest.counts),
        credentials_restored,
        credential_issues: issues,
        orphan_recordings,
        frontend_included: manifest.included.frontend,
        frontend_state,
        application_storage,
    })
}

async fn snapshot_current_database(pool: SqlitePool, destination: PathBuf) -> BackupResult<()>
where
    for<'e> &'e SqlitePool: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let result = sqlx::query("VACUUM INTO ?1")
        .bind(destination.to_string_lossy().to_string())
        .execute(&pool)
        .await;
    if let Err(error) = result {
        // VACUUM INTO can leave a partial file behind. It is not a rollback
        // source, so remove it rather than letting a later error path pick it.
        let _ = tokio::fs::remove_file(&destination).await;
        return Err(BackupError::Io(format!(
            "Could not snapshot the current profile before restoring: {error}"
        )));
    }
    let snapshot = tokio::fs::OpenOptions::new()
        .write(true)
        .open(&destination)
        .await
        .map_err(|error| io_context("Could not flush the recovery snapshot", error))?;
    snapshot
        .sync_all()
        .await
        .map_err(|error| io_context("Could not flush the recovery snapshot", error))?;
    Ok(())
}

fn move_if_exists(source: &Path, destination: &Path, absent_marker: &Path) -> BackupResult<()> {
    match std::fs::symlink_metadata(source) {
        Ok(_) => {
            let _ = std::fs::remove_file(absent_marker);
            std::fs::rename(source, destination).map_err(|error| {
                io_context(
                    "Could not move the current profile aside for a recovery snapshot",
                    error,
                )
            })?;
            super::sync_parent_dir(source)?;
            super::sync_parent_dir(destination)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::write(absent_marker, b"1").map_err(|error| {
                io_context(
                    "Could not record that a profile folder did not exist",
                    error,
                )
            })?;
            let file = std::fs::OpenOptions::new()
                .write(true)
                .open(absent_marker)
                .map_err(|error| io_context("Could not reopen the absent-folder record", error))?;
            file.sync_all()
                .map_err(|error| io_context("Could not flush the absent-folder record", error))?;
            super::sync_parent_dir(absent_marker)
        }
        Err(error) => Err(io_context("Could not inspect the current profile", error)),
    }
}

const DATABASE_SIDECAR_SUFFIXES: [&str; 3] = ["-journal", "-wal", "-shm"];

/// The staged install copy sits beside the live database, so a rename into place
/// stays inside one filesystem.
const RESTORE_INSTALL_PREFIX: &str = ".restore-install-";

fn remove_database_sidecar(path: &Path, suffix: &str) -> BackupResult<()> {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    match std::fs::remove_file(PathBuf::from(os)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_context("Could not replace the current database", error)),
    }
}

fn remove_database_sidecars(path: &Path) -> BackupResult<()> {
    for suffix in DATABASE_SIDECAR_SUFFIXES {
        remove_database_sidecar(path, suffix)?;
    }
    Ok(())
}

fn remove_database_files(path: &Path) -> BackupResult<()> {
    remove_database_sidecar(path, "")?;
    remove_database_sidecars(path)
}

/// Replace the live database with the staged copy without ever leaving the live
/// path absent.
///
/// Earlier revisions removed the live file and then copied the staged one into
/// place, so a failure between the two left the profile with no database. The
/// staged copy is now written to a temporary file beside the live database,
/// flushed, reopened read-only to prove the bytes on disk are a healthy app
/// database, and only then renamed over the live path. A same-directory rename
/// is atomic, so a failure before it leaves the original file untouched and a
/// failure at it leaves either the old file or the new one, never neither.
///
/// The old database's sidecars are removed before the rename. They are gone
/// after a clean pool close, but a leftover WAL must never be replayed onto the
/// restored file. The recovery snapshot and the prepared marker taken earlier
/// still cover a crash between the sidecar removal and the rename.
async fn install_staged_database(db_path: &Path, staged_db: &Path) -> BackupResult<()> {
    let parent = db_path
        .parent()
        .ok_or_else(|| BackupError::Io("The database path has no parent folder.".to_string()))?;
    let staged = parent.join(format!(
        "{RESTORE_INSTALL_PREFIX}{}.tmp",
        std::process::id()
    ));
    let outcome = stage_and_swap_database(db_path, staged_db, &staged).await;
    let _ = tokio::fs::remove_file(&staged).await;
    outcome
}

/// Collect the install copies an earlier process left behind.
///
/// The staged copy is named for the process that created it, so the removal at
/// the end of `install_staged_database` is the only code that ever collects it.
/// A process that exits mid-install leaves a complete copy of the profile
/// database beside the live one, and no later launch would ever match that
/// name. Startup removes them; the live database and its sidecars do not carry
/// the prefix and are never touched.
pub(crate) fn cleanup_stale_install_copies(db_path: &Path) {
    let Some(parent) = db_path.parent() else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(RESTORE_INSTALL_PREFIX) && name.ends_with(".tmp") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

async fn stage_and_swap_database(
    db_path: &Path,
    staged_db: &Path,
    staged: &Path,
) -> BackupResult<()> {
    tokio::fs::copy(staged_db, staged)
        .await
        .map_err(|error| io_context("Could not stage the restored database", error))?;
    {
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(staged)
            .await
            .map_err(|error| io_context("Could not reopen the staged database", error))?;
        file.sync_all()
            .await
            .map_err(|error| io_context("Could not flush the staged database", error))?;
    }
    let verification = crate::db::open::open_app_database_readonly_verified(staged)
        .await
        .map_err(|error| {
            BackupError::Unsupported(format!(
                "The staged database could not be verified before install: {}",
                error.message()
            ))
        })?;
    verification.close().await;

    remove_database_sidecars(db_path)?;
    let staged_owned = staged.to_path_buf();
    let install_target = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        super::replace_file(
            &staged_owned,
            &install_target,
            "Could not install the restored database",
        )
    })
    .await
    .map_err(|error| {
        BackupError::Io(format!("Could not install the restored database: {error}"))
    })??;
    super::sync_parent_dir(db_path)?;
    Ok(())
}

async fn restore_recordings(
    app: AppHandle,
    pool: SqlitePool,
    payload: PathBuf,
    manifest: &BackupManifest,
    state: &'static BackupOperationState,
) -> BackupResult<i64>
where
    for<'e> &'e SqlitePool: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let audio_dir = audio_store::open_managed_audio_dir(&app)
        .map_err(|error| io_context("Could not open the managed recordings folder", error))?;
    let destination_root = audio_store::audio_dir(&app)
        .map_err(|error| io_context("Could not resolve the recordings folder", error))?;
    super::sync_parent_dir(&destination_root)?;
    sqlx::query("UPDATE transcriptions SET audio_path = NULL")
        .execute(&pool)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not clear the previous recording paths: {error}"
            ))
        })?;
    let mut orphaned = 0i64;
    let mut relinks: Vec<(String, String)> = Vec::new();
    let mut seen_ids: HashSet<&str> = HashSet::new();
    let mut seen_files: HashSet<&str> = HashSet::new();
    for recording in &manifest.recordings {
        if state.check_cancelled().is_err() {
            return Err(BackupError::Cancelled);
        }
        let Some(name) = recording
            .entry
            .strip_prefix(RECORDINGS_PREFIX)
            .filter(|name| super::is_safe_component(name))
        else {
            return Err(BackupError::Unsupported(
                "The archive contains a recording with an invalid file name.".to_string(),
            ));
        };
        if !seen_files.insert(name) {
            return Err(BackupError::Unsupported(
                "The archive lists the same recording file twice.".to_string(),
            ));
        }
        if let Some(id) = &recording.transcription_id {
            if name != audio_store::audio_file_name_for(id) {
                return Err(BackupError::Unsupported(
                    "A recording in this backup does not match its transcription.".to_string(),
                ));
            }
        }
        let staged = payload.join(&recording.entry);
        let source = tokio::fs::File::open(&staged)
            .await
            .map_err(|error| io_context("Could not read a staged recording", error))?
            .into_std()
            .await;
        audio_store::write_managed_file(&audio_dir, std::ffi::OsStr::new(name), source)
            .map_err(|error| io_context("Could not restore a recording", error))?;
        let restored = destination_root.join(name);
        let restored_file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&restored)
            .await
            .map_err(|error| io_context("Could not reopen a restored recording", error))?;
        restored_file
            .sync_all()
            .await
            .map_err(|error| io_context("Could not flush a restored recording", error))?;
        super::sync_parent_dir(&restored)?;
        match &recording.transcription_id {
            Some(id) => {
                if !seen_ids.insert(id.as_str()) {
                    return Err(BackupError::Unsupported(
                        "The archive lists the same recording twice.".to_string(),
                    ));
                }
                relinks.push((
                    id.clone(),
                    destination_root.join(name).to_string_lossy().to_string(),
                ));
            }
            None => orphaned += 1,
        }
    }
    orphaned += relink_recordings(&pool, &relinks, state).await?;
    // The archived snapshot carries no audio paths, so a row that was waiting
    // for a retry is only still waiting if this restore relinked its recording.
    // Without that recording the flag would promise a retry that cannot run.
    sqlx::query("UPDATE transcriptions SET recovery_pending = NULL WHERE audio_path IS NULL")
        .execute(&pool)
        .await
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not retire retries whose recording is absent: {error}"
            ))
        })?;
    Ok(orphaned)
}

async fn relink_recordings(
    pool: &SqlitePool,
    relinks: &[(String, String)],
    state: &BackupOperationState,
) -> BackupResult<i64> {
    if relinks.is_empty() {
        return Ok(0);
    }
    let mut transaction = pool.begin().await.map_err(|error| {
        BackupError::Io(format!(
            "Could not start relinking restored recordings: {error}"
        ))
    })?;
    let mut orphaned = 0i64;
    for (id, destination) in relinks {
        state.check_cancelled()?;
        let updated = sqlx::query("UPDATE transcriptions SET audio_path = ?1 WHERE id = ?2")
            .bind(destination)
            .bind(id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| {
                BackupError::Io(format!("Could not relink a restored recording: {error}"))
            })?;
        if updated.rows_affected() == 0 {
            orphaned += 1;
        }
    }
    transaction.commit().await.map_err(|error| {
        BackupError::Io(format!(
            "Could not commit restored recording links: {error}"
        ))
    })?;
    Ok(orphaned)
}

fn restore_assets(
    app: &AppHandle,
    payload: &Path,
    manifest: &BackupManifest,
    state: &'static BackupOperationState,
) -> BackupResult<()> {
    if !manifest.included.assets {
        return Ok(());
    }
    let repo = StorageRepo::new(app)
        .map_err(|error| io_context("Could not open the managed assets folder", error))?;
    let storage_root = crate::system::paths::storage_dir(app)
        .map_err(|error| io_context("Could not resolve the managed assets folder", error))?;
    super::sync_parent_dir(&storage_root)?;
    let staged_root = payload.join("assets/storage");
    let files = collect_staged_files(&staged_root)?;
    for relative in files {
        state.check_cancelled()?;
        let relative_str = relative
            .to_str()
            .ok_or_else(|| {
                BackupError::Unsupported(
                    "The archive contains an asset path that cannot be represented.".to_string(),
                )
            })?
            .replace(std::path::MAIN_SEPARATOR, "/");
        let mut source = std::fs::File::open(staged_root.join(&relative))
            .map_err(|error| io_context("Could not read a staged asset", error))?;
        repo.copy_file_in(&relative_str, &mut source)
            .map_err(|error| io_context("Could not restore a managed asset", error))?;
        repo.sync_file(&relative_str)
            .map_err(|error| io_context("Could not flush a restored managed asset", error))?;
    }
    Ok(())
}

async fn restore_models(
    app: &AppHandle,
    payload: &Path,
    manifest: &BackupManifest,
    state: &'static BackupOperationState,
) -> BackupResult<()> {
    if !manifest.included.models {
        return Ok(());
    }
    let destination = paths::models_dir_path(app)
        .map_err(|error| io_context("Could not resolve the models folder", error))?;
    tokio::fs::create_dir_all(&destination)
        .await
        .map_err(|error| io_context("Could not create the models folder", error))?;
    super::sync_parent_dir(&destination)?;
    let staged_root = payload.join("models");
    let files = collect_staged_files(&staged_root)?;
    for relative in files {
        state.check_cancelled()?;
        let name = relative.file_name().ok_or_else(|| {
            BackupError::Unsupported("The archive contains an invalid model path.".to_string())
        })?;
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if lower.ends_with(".download") || lower.ends_with(".part") || lower.ends_with(".tmp") {
            continue;
        }
        let target = destination.join(name);
        match tokio::fs::remove_file(&target).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(io_context("Could not replace a model file", error));
            }
        }
        copy_model_with_cancel(&staged_root.join(&relative), &target, state).await?;
    }
    Ok(())
}

async fn copy_model_with_cancel(
    source: &Path,
    target_path: &Path,
    state: &'static BackupOperationState,
) -> BackupResult<()> {
    let mut source = tokio::fs::File::open(source)
        .await
        .map_err(|error| io_context("Could not read a staged model file", error))?;
    let mut target = tokio::fs::File::create(target_path)
        .await
        .map_err(|error| io_context("Could not create a model file", error))?;
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        state.check_cancelled()?;
        let read = source
            .read(&mut buffer)
            .await
            .map_err(|error| io_context("Could not read a staged model file", error))?;
        if read == 0 {
            break;
        }
        target
            .write_all(&buffer[..read])
            .await
            .map_err(|error| io_context("Could not restore a model file", error))?;
    }
    target
        .flush()
        .await
        .map_err(|error| io_context("Could not flush a restored model file", error))?;
    target
        .sync_all()
        .await
        .map_err(|error| io_context("Could not flush a restored model file", error))?;
    super::sync_parent_dir(target_path)?;
    Ok(())
}

fn collect_staged_files(root: &Path) -> BackupResult<Vec<PathBuf>> {
    let mut files = Vec::new();
    if !root.is_dir() {
        return Ok(files);
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir)
            .map_err(|error| io_context("Could not list the restore staging area", error))?
        {
            let entry = entry.map_err(|error| io_context("Could not list a staged file", error))?;
            let file_type = entry
                .file_type()
                .map_err(|error| io_context("Could not inspect a staged file", error))?;
            if file_type.is_symlink() {
                return Err(BackupError::Unsupported(
                    "The archive contains a symbolic link.".to_string(),
                ));
            }
            if file_type.is_dir() {
                stack.push(entry.path());
            } else if file_type.is_file() {
                let relative = entry
                    .path()
                    .strip_prefix(root)
                    .map_err(|_| {
                        BackupError::Unsupported(
                            "The archive contains a path outside the staging area.".to_string(),
                        )
                    })?
                    .to_path_buf();
                files.push(relative);
            }
        }
    }
    files.sort();
    Ok(files)
}

fn safe_credential_name(name: &str) -> String {
    name.chars()
        .filter(|value| !value.is_control())
        .take(120)
        .collect()
}

async fn restore_credentials(
    pool: SqlitePool,
    credentials: &PortableCredentials,
    state: &'static BackupOperationState,
) -> BackupResult<(i64, Vec<String>)>
where
    for<'e> &'e SqlitePool: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let mut restored = 0i64;
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    for credential in &credentials.credentials {
        state.check_cancelled()?;
        if !seen.insert(credential.id.as_str()) {
            return Err(BackupError::Unsupported(
                "The archive lists the same stored key twice.".to_string(),
            ));
        }
        let provider = credential.provider.trim();
        if credential.id.is_empty()
            || credential.id.len() > 255
            || credential.id.chars().any(char::is_control)
            || provider.is_empty()
            || provider.len() > 128
            || provider.chars().any(char::is_control)
        {
            return Err(BackupError::Unsupported(
                "A stored key in this backup has invalid metadata.".to_string(),
            ));
        }
        let name = safe_credential_name(&credential.name);
        let base_url = credential
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty());
        let azure_region = credential
            .azure_region
            .as_deref()
            .map(str::trim)
            .filter(|region| !region.is_empty());
        let empty_key_allowed = credential.secret.is_empty() && provider_allows_empty_key(provider);
        if let Some(reason) =
            super::portable_credential_problem(provider, base_url, azure_region, &credential.secret)
        {
            issues.push(format!(
                "{name} ({provider}): {reason} Re-enter this key after restoring."
            ));
            continue;
        }
        let updated = if empty_key_allowed {
            sqlx::query(
                "UPDATE api_keys
                 SET salt = '', key_hash = '', key_ciphertext = '', key_suffix = NULL,
                     base_url = ?1, azure_region = ?2, provider = ?3
                 WHERE id = ?4",
            )
            .bind(base_url)
            .bind(azure_region)
            .bind(provider)
            .bind(&credential.id)
            .execute(&pool)
            .await
        } else {
            let protected = protect_api_key(&credential.secret)
                .map_err(|error| BackupError::Io(error.to_string()))?;
            sqlx::query(
                "UPDATE api_keys
                 SET salt = ?1, key_hash = ?2, key_ciphertext = ?3, key_suffix = ?4,
                     base_url = ?6, azure_region = ?7, provider = ?8
                 WHERE id = ?5",
            )
            .bind(&protected.salt_b64)
            .bind(&protected.hash_b64)
            .bind(&protected.ciphertext_b64)
            .bind(&protected.key_suffix)
            .bind(&credential.id)
            .bind(base_url)
            .bind(azure_region)
            .bind(provider)
            .execute(&pool)
            .await
        }
        .map_err(|error| {
            BackupError::Io(format!(
                "Could not re-encrypt a restored credential: {error}"
            ))
        })?;
        if updated.rows_affected() != 1 {
            return Err(BackupError::Unsupported(
                "A stored key in this backup does not match the restored database.".to_string(),
            ));
        }
        restored += 1;
    }
    Ok((restored, issues))
}

fn read_frontend_payload(payload: &Path, entry: &str) -> BackupResult<Option<String>> {
    let Some(raw) = super::archive::read_staged_text(payload, entry, MAX_FRONTEND_BYTES)? else {
        return Ok(None);
    };
    if raw.len() as u64 > MAX_FRONTEND_BYTES {
        return Err(BackupError::Unsupported(
            "The restored settings are larger than this version supports.".to_string(),
        ));
    }
    if let Some(problem) = super::frontend_payload_problem(entry, &raw) {
        return Err(BackupError::Unsupported(problem));
    }
    Ok(Some(raw))
}

async fn rollback_restore(
    app: AppHandle,
    database: OptionKeyDatabase,
    recovery_dir: PathBuf,
) -> bool {
    let db_path = match paths::database_path(&app) {
        Ok(path) => path,
        Err(_) => return false,
    };
    let app_data = match app.path().app_data_dir() {
        Ok(path) => path,
        Err(_) => return false,
    };
    let snapshot = recovery_dir.join("profile.sqlite");
    // Prove the rollback source opens before replacing the live database with
    // it. A corrupt snapshot must leave the current profile in place.
    match open_app_database_readonly_verified(&snapshot).await {
        Ok(pool) => pool.close().await,
        Err(_) => return false,
    }
    database.pool().close().await;
    if remove_database_files(&db_path).is_err() {
        return false;
    }
    if tokio::fs::copy(&snapshot, &db_path).await.is_err() {
        return false;
    }
    let sync_file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(&db_path)
        .await;
    let Ok(sync_file) = sync_file else {
        return false;
    };
    if sync_file.sync_all().await.is_err() || super::sync_parent_dir(&db_path).is_err() {
        return false;
    }
    for name in ["transcription-audio", "storage", "transcription-models"] {
        let absent_marker = recovery_dir.join(format!(".absent-{name}"));
        if !rollback_dir(
            &recovery_dir.join(name),
            &app_data.join(name),
            &absent_marker,
        ) {
            return false;
        }
    }
    match crate::db::open::open_app_database_strict(&db_path).await {
        Ok(pool) => {
            let _ = database.replace_pool(pool);
            if record_restore_rolled_back(&app).is_err() || remove_restore_marker(&app).is_err() {
                return false;
            }
            let _ = tokio::fs::remove_dir_all(&recovery_dir).await;
            true
        }
        Err(_) => false,
    }
}

/// Put a profile folder back only when the recovery copy exists. A failed
/// restore may stop before it moves a folder aside, and deleting the live
/// folder in that case would destroy data the rollback was meant to protect.
/// A folder that did not exist before the restore is removed instead, because
/// everything in it came from the archive.
fn rollback_dir(recovery: &Path, current: &Path, absent_marker: &Path) -> bool {
    let recovery_present = match std::fs::symlink_metadata(recovery) {
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => return false,
    };
    if !recovery_present {
        if !absent_marker.exists() {
            return true;
        }
        if current.exists() && std::fs::remove_dir_all(current).is_err() {
            return false;
        }
        if super::sync_parent_dir(current).is_err() {
            return false;
        }
        return std::fs::remove_file(absent_marker)
            .map(|()| super::sync_parent_dir(current).is_ok())
            .unwrap_or(false);
    }
    let _ = std::fs::remove_dir_all(current);
    if restore_dir(recovery, current).is_err() {
        return false;
    }
    let _ = std::fs::remove_file(absent_marker);
    true
}

fn restore_dir(source: &Path, destination: &Path) -> BackupResult<()> {
    match std::fs::symlink_metadata(source) {
        Ok(_) => {
            std::fs::rename(source, destination).map_err(|error| {
                io_context("Could not restore a previous profile folder", error)
            })?;
            super::sync_parent_dir(destination)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_context("Could not inspect the recovery snapshot", error)),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        cleanup_stale_install_copies, copy_archive_with_limit, ensure_archive_matches_inspection,
        ensure_archive_outside_replaced_folders, install_staged_database,
        record_restore_rolled_back_at, recover_prepared_restore, relink_recordings, rollback_dir,
        take_restore_rolled_back_at, validate_archive_file, verify_recovery_snapshot,
    };
    use crate::system::backup::{
        BackupError, BackupOperationState, IncludedCategories, MAX_ARCHIVE_BYTES,
    };

    /// A staged database that fails validation must not replace the live file.
    ///
    /// The install used to delete the live database and then copy the staged
    /// one over it, so an unreadable staged file left the profile with no
    /// database at all. The atomic install keeps the original until the rename,
    /// and the rename only runs after the staged bytes verify.
    #[tokio::test]
    async fn a_failed_staged_install_leaves_the_original_database_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("profile.sqlite");
        let original = b"the original database bytes".as_slice();
        std::fs::write(&db_path, original).unwrap();
        let staged = dir.path().join("staged.sqlite");
        std::fs::write(&staged, b"this is not a sqlite database").unwrap();

        let error = install_staged_database(&db_path, &staged)
            .await
            .expect_err("an invalid staged database must not install");
        // The invalid bytes are caught by the read-only verification, so the
        // error names that step rather than the rename.
        assert!(
            matches!(&error, BackupError::Unsupported(message) if message.starts_with("The staged database could not be verified")),
            "the verification must reject the staged bytes, got {error:?}"
        );

        assert_eq!(
            std::fs::read(&db_path).unwrap(),
            original,
            "the live database must survive a failed install unchanged"
        );
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".restore-install-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "the staged temp must be cleaned up, found {leftovers:?}"
        );
    }

    /// An interrupted install leaves the staged copy beside the live database
    /// under the dead process's name, so nothing later would collect it. Startup
    /// removes those copies and leaves the live database and its sidecars alone.
    #[test]
    fn startup_removes_a_leftover_install_copy_and_keeps_the_live_database() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("profile.sqlite");
        std::fs::write(&db_path, b"live database").unwrap();
        let wal = dir.path().join("profile.sqlite-wal");
        std::fs::write(&wal, b"live wal").unwrap();
        let leftover = dir.path().join(".restore-install-99999.tmp");
        std::fs::write(&leftover, b"stale copy").unwrap();

        cleanup_stale_install_copies(&db_path);

        assert!(
            !leftover.exists(),
            "the leftover install copy must be removed at startup"
        );
        assert_eq!(
            std::fs::read(&db_path).unwrap(),
            b"live database",
            "the live database must survive the sweep"
        );
        assert_eq!(
            std::fs::read(&wal).unwrap(),
            b"live wal",
            "the live sidecars must survive the sweep"
        );
    }

    /// A failed staged install must not fail the next one. The leftover from the
    /// earlier process carries a different name, and the next install has to
    /// succeed without tripping over it.
    #[tokio::test]
    async fn a_leftover_install_copy_does_not_fail_the_next_install() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("profile.sqlite");
        let pool = crate::db::open::open_app_database_strict(&db_path)
            .await
            .unwrap();
        pool.close().await;
        std::fs::write(dir.path().join(".restore-install-99999.tmp"), b"stale").unwrap();
        let staged = dir.path().join("staged.sqlite");
        let staged_pool = crate::db::open::open_app_database_strict(&staged)
            .await
            .unwrap();
        staged_pool.close().await;

        install_staged_database(&db_path, &staged)
            .await
            .expect("a leftover copy must not block the next install");

        assert!(db_path.is_file(), "the live database must be installed");
        assert!(
            dir.path().join(".restore-install-99999.tmp").exists(),
            "the sweep is a startup step, so an install leaves the older copy for it"
        );
    }

    /// A staged copy that cannot be read must not reach the swap.
    ///
    /// The verification and rename failures are covered above. This covers the
    /// first I/O step, the copy that stages the extracted database beside the
    /// live file, and proves the live database is still openable and queryable
    /// afterwards rather than only unchanged byte for byte.
    #[tokio::test]
    async fn a_failed_staged_copy_leaves_the_original_database_readable() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("profile.sqlite");
        let pool = crate::db::open::open_app_database_strict(&db_path)
            .await
            .expect("build a migrated live database");
        pool.close().await;

        // The extracted payload carries no database entry, so the copy cannot
        // run. The parent folder is absent too, which keeps the failure at the
        // source read on every platform.
        let missing_staged = dir.path().join("extracted").join("app.sqlite");

        let error = install_staged_database(&db_path, &missing_staged)
            .await
            .expect_err("a staged copy that cannot be read must not install");
        assert!(
            matches!(&error, BackupError::Io(message) if message.starts_with("Could not stage the restored database")),
            "the copy must fail before the swap, got {error:?}"
        );

        let reopened = crate::db::open::open_app_database_readonly_verified(&db_path)
            .await
            .expect("the live database must stay readable after a failed copy");
        let tables: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master")
            .fetch_one(&reopened)
            .await
            .expect("the live database must answer a query");
        assert!(tables > 0, "the live database must keep its schema");
        reopened.close().await;

        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".restore-install-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "the staged temp must be cleaned up, found {leftovers:?}"
        );
    }

    #[tokio::test]
    async fn a_failed_replacement_leaves_the_destination_and_cleans_the_temp() {
        let dir = tempfile::tempdir().unwrap();
        let staged = dir.path().join("staged.sqlite");
        let pool = crate::db::open::open_app_database_strict(&staged)
            .await
            .expect("build a migrated database to stage");
        pool.close().await;

        // A directory cannot be renamed over, so the swap fails after the staged
        // copy verified. The point is the failure path: the destination is
        // untouched and the temp copy is removed.
        let db_path = dir.path().join("profile.sqlite");
        std::fs::create_dir_all(&db_path).unwrap();

        let error = install_staged_database(&db_path, &staged)
            .await
            .expect_err("a replacement that cannot run must not report success");
        // The staging and verification steps also fail closed and clean up, so
        // the error has to name the rename. Without this, a regression that
        // rejects a valid staged database would pass the assertions below.
        assert!(
            matches!(&error, BackupError::Io(message) if message.starts_with("Could not install the restored database")),
            "the replacement itself must fail, got {error:?}"
        );
        assert!(
            db_path.is_dir(),
            "the destination must survive a failed replacement"
        );
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".restore-install-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "the staged temp must be cleaned up, found {leftovers:?}"
        );
    }

    #[tokio::test]
    async fn the_archive_copy_stops_at_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.mvbackup");
        std::fs::write(&source, b"abcdef").unwrap();
        let target = dir.path().join("target.mvbackup");
        let state = crate::system::backup::BackupOperationState::default();
        assert!(matches!(
            copy_archive_with_limit(&source, &target, 5, &state).await,
            Err(BackupError::Unsupported(_))
        ));
        assert!(!target.exists());

        let source = dir.path().join("small.mvbackup");
        std::fs::write(&source, b"abcde").unwrap();
        let hash = copy_archive_with_limit(&source, &target, 5, &state)
            .await
            .unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"abcde");
        assert_eq!(hash, crate::system::backup::sha256_hex(b"abcde"));
    }

    #[tokio::test]
    async fn the_archive_copy_stops_when_the_restore_is_cancelled() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.mvbackup");
        std::fs::write(&source, vec![7u8; 512 * 1024]).unwrap();
        let target = dir.path().join("target.mvbackup");
        let state = crate::system::backup::BackupOperationState::default();
        let _guard = state.begin("restore").unwrap();
        assert!(state.cancel());

        assert!(matches!(
            copy_archive_with_limit(&source, &target, u64::MAX, &state).await,
            Err(BackupError::Cancelled)
        ));
        assert!(!target.exists());
    }

    #[test]
    fn an_inspected_archive_must_keep_its_size_and_modification_time() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("profile.mvbackup");
        std::fs::write(&archive, b"abc").unwrap();
        let metadata = std::fs::metadata(&archive).unwrap();

        assert!(ensure_archive_matches_inspection(&metadata, Some(3), None).is_ok());
        assert!(ensure_archive_matches_inspection(&metadata, None, Some(0)).is_ok());
        assert!(matches!(
            ensure_archive_matches_inspection(&metadata, Some(4), None),
            Err(BackupError::InvalidInput(_))
        ));
        let modified_ms = metadata
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        assert!(matches!(
            ensure_archive_matches_inspection(&metadata, None, Some(modified_ms + 1)),
            Err(BackupError::InvalidInput(_))
        ));
    }

    #[test]
    fn an_oversized_archive_is_refused_before_it_is_copied() {
        assert!(matches!(
            validate_archive_file(true, MAX_ARCHIVE_BYTES + 1),
            Err(BackupError::Unsupported(_))
        ));
        assert!(validate_archive_file(true, MAX_ARCHIVE_BYTES).is_ok());
        assert!(matches!(
            validate_archive_file(false, 0),
            Err(BackupError::InvalidInput(_))
        ));
    }

    #[test]
    fn an_archive_inside_a_replaced_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let recordings = app_data.join("transcription-audio");
        std::fs::create_dir(&recordings).unwrap();
        let inside = recordings.join("profile.mvbackup");
        std::fs::write(&inside, b"archive").unwrap();
        let outside = app_data.join("profile.mvbackup");
        std::fs::write(&outside, b"archive").unwrap();

        let mut included = IncludedCategories {
            recordings: true,
            ..IncludedCategories::default()
        };
        assert!(ensure_archive_outside_replaced_folders(app_data, &inside, &included).is_err());
        assert!(ensure_archive_outside_replaced_folders(app_data, &outside, &included).is_ok());

        included.recordings = false;
        assert!(ensure_archive_outside_replaced_folders(app_data, &inside, &included).is_ok());
    }

    #[test]
    fn rollback_record_is_cleared_once_the_renderer_reads_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup-restore-rolled-back");

        assert!(!take_restore_rolled_back_at(&path).unwrap());
        record_restore_rolled_back_at(&path).unwrap();
        assert!(path.is_file());
        assert!(take_restore_rolled_back_at(&path).unwrap());
        assert!(!path.exists());
        assert!(!take_restore_rolled_back_at(&path).unwrap());
    }

    #[test]
    fn recovery_snapshot_must_be_a_readable_database() {
        let dir = tempfile::tempdir().unwrap();
        let snapshot = dir.path().join("profile.sqlite");
        std::fs::write(&snapshot, b"not a database").unwrap();

        assert!(verify_recovery_snapshot(&snapshot).is_err());
    }

    #[test]
    fn rollback_restores_a_folder_that_was_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let recovery = dir.path().join("recovery");
        let current = dir.path().join("current");
        std::fs::create_dir_all(&recovery).unwrap();
        std::fs::write(recovery.join("old.txt"), b"old").unwrap();
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(current.join("new.txt"), b"new").unwrap();

        assert!(rollback_dir(
            &recovery,
            &current,
            &dir.path().join(".absent")
        ));
        assert_eq!(std::fs::read(current.join("old.txt")).unwrap(), b"old");
        assert!(!current.join("new.txt").exists());
        assert!(!recovery.exists());
    }

    #[test]
    fn interrupted_restore_puts_back_the_previous_database_and_recordings() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("app-data");
        let recovery = app_data.join("backup-recovery-1-1");
        let db = app_data.join("mausvoice.db");
        std::fs::create_dir_all(app_data.join("transcription-audio")).unwrap();
        std::fs::write(app_data.join("transcription-audio/new.wav"), b"new").unwrap();
        std::fs::write(&db, b"new-db").unwrap();
        std::fs::create_dir_all(recovery.join("transcription-audio")).unwrap();
        std::fs::write(recovery.join("profile.sqlite"), b"old-db").unwrap();
        std::fs::write(recovery.join("transcription-audio/old.wav"), b"old").unwrap();

        recover_prepared_restore(&app_data, &db, &recovery).unwrap();

        assert_eq!(std::fs::read(&db).unwrap(), b"old-db");
        assert_eq!(
            std::fs::read(app_data.join("transcription-audio/old.wav")).unwrap(),
            b"old"
        );
        assert!(!app_data.join("transcription-audio/new.wav").exists());
    }

    #[test]
    fn interrupted_restore_without_a_snapshot_leaves_the_live_profile_alone() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("app-data");
        let recovery = app_data.join("backup-recovery-1-1");
        let db = app_data.join("mausvoice.db");
        std::fs::create_dir_all(&recovery).unwrap();
        std::fs::write(&db, b"live-db").unwrap();

        assert!(recover_prepared_restore(&app_data, &db, &recovery).is_err());
        assert_eq!(std::fs::read(&db).unwrap(), b"live-db");
    }

    #[test]
    fn rollback_leaves_a_live_folder_when_no_recovery_copy_was_made() {
        let dir = tempfile::tempdir().unwrap();
        let recovery = dir.path().join("recovery");
        let current = dir.path().join("current");
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(current.join("live.txt"), b"live").unwrap();

        assert!(rollback_dir(
            &recovery,
            &current,
            &dir.path().join(".absent")
        ));
        assert_eq!(std::fs::read(current.join("live.txt")).unwrap(), b"live");
    }

    #[test]
    fn rollback_removes_a_folder_that_did_not_exist_before_restore() {
        let dir = tempfile::tempdir().unwrap();
        let recovery = dir.path().join("recovery");
        let current = dir.path().join("current");
        let marker = dir.path().join(".absent-current");
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(current.join("imported.txt"), b"imported").unwrap();
        std::fs::write(&marker, b"1").unwrap();

        assert!(rollback_dir(&recovery, &current, &marker));
        assert!(!current.exists());
        assert!(!marker.exists());
    }

    #[test]
    fn rollback_keeps_the_absent_marker_when_the_folder_cannot_be_removed() {
        let dir = tempfile::tempdir().unwrap();
        let recovery = dir.path().join("recovery");
        let current = dir.path().join("current");
        let marker = dir.path().join(".absent-current");
        std::fs::write(&current, b"not a directory").unwrap();
        std::fs::write(&marker, b"1").unwrap();

        assert!(!rollback_dir(&recovery, &current, &marker));
        assert!(marker.exists());
    }

    #[tokio::test]
    async fn relinking_recordings_commits_links_and_counts_orphans() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE transcriptions (id TEXT PRIMARY KEY, audio_path TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO transcriptions (id, audio_path) VALUES ('a', NULL), ('b', NULL)")
            .execute(&pool)
            .await
            .unwrap();
        let state = BackupOperationState::default();

        let orphaned = relink_recordings(
            &pool,
            &[
                ("a".to_string(), "/audio/a.wav".to_string()),
                ("missing".to_string(), "/audio/m.wav".to_string()),
            ],
            &state,
        )
        .await
        .unwrap();

        assert_eq!(orphaned, 1);
        let path: Option<String> =
            sqlx::query_scalar("SELECT audio_path FROM transcriptions WHERE id = 'a'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(path.as_deref(), Some("/audio/a.wav"));
    }

    #[tokio::test]
    async fn relinking_recordings_stops_before_writing_when_cancelled() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE transcriptions (id TEXT PRIMARY KEY, audio_path TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO transcriptions (id, audio_path) VALUES ('a', NULL)")
            .execute(&pool)
            .await
            .unwrap();
        let state = BackupOperationState::default();
        let _guard = state.begin("restore").unwrap();
        assert!(state.cancel());

        let result = relink_recordings(
            &pool,
            &[("a".to_string(), "/audio/a.wav".to_string())],
            &state,
        )
        .await;

        assert!(matches!(result, Err(BackupError::Cancelled)));
        let path: Option<String> =
            sqlx::query_scalar("SELECT audio_path FROM transcriptions WHERE id = 'a'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(path, None);
    }

    #[cfg(unix)]
    #[test]
    fn rollback_restores_a_recovery_entry_that_is_a_broken_symlink() {
        use std::os::unix::fs::symlink;
        use std::path::Path;

        let dir = tempfile::tempdir().unwrap();
        let recovery = dir.path().join("recovery");
        let current = dir.path().join("current");
        symlink("../missing-profile", &recovery).unwrap();
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(current.join("new.txt"), b"new").unwrap();

        assert!(rollback_dir(
            &recovery,
            &current,
            &dir.path().join(".absent")
        ));
        assert_eq!(
            std::fs::read_link(&current).unwrap(),
            Path::new("../missing-profile")
        );
        assert!(!current.join("new.txt").exists());
        assert!(std::fs::symlink_metadata(&recovery).is_err());
    }
}
