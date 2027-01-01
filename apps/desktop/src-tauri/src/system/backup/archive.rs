use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use age::secrecy::SecretString;
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;
use zip::read::{ArchiveOffset, Config};
use zip::ZipArchive;

use super::{
    io_context, validate_entry_path, BackupError, BackupManifest, BackupResult, ASSETS_PREFIX,
    CREDENTIALS_ENTRY, DATABASE_ENTRY, FRONTEND_STATE_ENTRY, FRONTEND_STORAGE_ENTRY,
    MANIFEST_ENTRY, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_MANIFEST_BYTES,
    MAX_SINGLE_ENTRY_BYTES, MAX_UNCOMPRESSED_BYTES, MODELS_PREFIX, RECORDINGS_PREFIX,
};

/// Progress is reported in coarse steps so a multi-gigabyte model backup does
/// not flood the event channel.
pub(crate) const PROGRESS_STEP_BYTES: u64 = 32 * 1024 * 1024;

/// Write with a pinned work factor so every build produces the same cost. Reads
/// allow one step above it, which caps the scrypt buffer at 512 MiB instead of
/// the 4 GiB that factor 22 would allocate before the password is checked.
const SCRYPT_WORK_FACTOR: u8 = 18;
const SCRYPT_MAX_WORK_FACTOR: u8 = 19;

const MAX_CENTRAL_NAME_BYTES: u64 = 4096;
const MAX_CENTRAL_METADATA_BYTES: u64 = 64 * 1024 * 1024;

struct CountingReader<'a, R> {
    inner: R,
    processed: u64,
    total: u64,
    next_report: u64,
    cancelled: &'a dyn Fn() -> bool,
    report: &'a mut dyn FnMut(u64, u64),
}

impl<R: Read> Read for CountingReader<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if (self.cancelled)() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::ConnectionAborted,
                "backup cancelled",
            ));
        }
        let read = self.inner.read(buffer)?;
        self.processed += read as u64;
        if self.processed >= self.next_report {
            (self.report)(self.processed, self.total);
            self.next_report = self.processed + PROGRESS_STEP_BYTES;
        }
        Ok(read)
    }
}

struct HashingReader<R> {
    inner: R,
    hasher: Arc<Mutex<Sha256>>,
}

impl<R: Read> Read for HashingReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.inner.read(buffer)?;
        if read > 0 {
            self.hasher
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .update(&buffer[..read]);
        }
        Ok(read)
    }
}

fn cancelled_io_error() -> BackupError {
    BackupError::Cancelled
}

/// Encrypt `input` into `output` with an age passphrase recipient. The age
/// header carries a fresh random salt; every archive therefore uses a distinct
/// scrypt key even when the user reuses a password.
pub fn encrypt_file(
    input: &Path,
    output: &Path,
    password: &str,
    total: u64,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64, u64),
) -> BackupResult<()> {
    let mut source = File::open(input)
        .map_err(|error| io_context("Could not open the archive payload", error))?;
    let destination = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|error| io_context("Could not create the backup file", error))?;
    let mut recipient = age::scrypt::Recipient::new(SecretString::from(password.to_owned()));
    recipient.set_work_factor(SCRYPT_WORK_FACTOR);
    let encryptor =
        age::Encryptor::with_recipients(std::iter::once(&recipient as &dyn age::Recipient))
            .map_err(|error| io_context("Could not start encrypting the backup", error))?;
    let mut writer = encryptor
        .wrap_output(destination)
        .map_err(|error| io_context("Could not start encrypting the backup", error))?;
    let mut reader = CountingReader {
        inner: &mut source,
        processed: 0,
        total,
        next_report: PROGRESS_STEP_BYTES,
        cancelled,
        report,
    };
    match std::io::copy(&mut reader, &mut writer) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionAborted => {
            return Err(cancelled_io_error());
        }
        Err(error) => {
            return Err(io_context("Could not encrypt the backup payload", error));
        }
    }
    writer
        .finish()
        .map_err(|error| io_context("Could not finish the encrypted backup", error))?;
    Ok(())
}

/// Decrypt an age archive into a plaintext ZIP staging file.
pub fn decrypt_file(
    input: &Path,
    output: &Path,
    password: &str,
    total: u64,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64, u64),
) -> BackupResult<String> {
    let source =
        File::open(input).map_err(|error| io_context("Could not open the backup file", error))?;
    let archive_hasher = Arc::new(Mutex::new(Sha256::new()));
    let hashing_source = HashingReader {
        inner: source,
        hasher: Arc::clone(&archive_hasher),
    };
    let decryptor = age::Decryptor::new(std::io::BufReader::new(hashing_source)).map_err(|_| {
        BackupError::Unsupported("This file is not a mausVoice backup archive.".to_string())
    })?;
    let mut identity = age::scrypt::Identity::new(SecretString::from(password.to_owned()));
    identity.set_max_work_factor(SCRYPT_MAX_WORK_FACTOR);
    let mut plaintext = decryptor
        .decrypt(std::iter::once(&identity as &dyn age::Identity))
        .map_err(|error| match error {
            age::DecryptError::ExcessiveWork { .. } => BackupError::Unsupported(
                "This backup needs more memory to decrypt than mausVoice allows.".to_string(),
            ),
            age::DecryptError::NoMatchingKeys
            | age::DecryptError::KeyDecryptionFailed
            | age::DecryptError::DecryptionFailed => BackupError::WrongPassword,
            age::DecryptError::InvalidHeader | age::DecryptError::InvalidMac => {
                BackupError::Unsupported(
                    "The backup could not be decrypted. The file is damaged.".to_string(),
                )
            }
            other => io_context(
                "Could not read the backup header",
                std::io::Error::other(other.to_string()),
            ),
        })?;
    let mut destination = File::create(output)
        .map_err(|error| io_context("Could not create the decrypted staging file", error))?;
    let max_plaintext = total
        .saturating_add(64 * 1024 * 1024)
        .min(MAX_ARCHIVE_BYTES);
    let mut reader = CountingReader {
        inner: &mut plaintext,
        processed: 0,
        total,
        next_report: PROGRESS_STEP_BYTES,
        cancelled,
        report,
    };
    let mut written = 0u64;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        if cancelled() {
            return Err(cancelled_io_error());
        }
        let read = match reader.read(&mut buffer) {
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == std::io::ErrorKind::ConnectionAborted => {
                return Err(cancelled_io_error());
            }
            // The header already proved the password, so a payload
            // authentication failure means the encrypted stream is damaged.
            Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
                return Err(BackupError::Unsupported(
                    "The backup could not be decrypted. The file is damaged.".to_string(),
                ));
            }
            Err(error) => {
                return Err(io_context("Could not decrypt the backup payload", error));
            }
        };
        if read == 0 {
            break;
        }
        written = written.saturating_add(read as u64);
        if written > max_plaintext {
            return Err(BackupError::Unsupported(
                "The decrypted backup is larger than this version of mausVoice supports."
                    .to_string(),
            ));
        }
        destination
            .write_all(&buffer[..read])
            .map_err(|error| io_context("Could not write the decrypted staging file", error))?;
    }
    destination
        .flush()
        .map_err(|error| io_context("Could not flush the decrypted staging file", error))?;
    let hasher = archive_hasher
        .lock()
        .map_err(|_| BackupError::Io("Could not read the backup hash.".to_string()))?;
    Ok(format!("{:x}", hasher.clone().finalize()))
}

pub fn read_manifest(zip_path: &Path) -> BackupResult<BackupManifest> {
    reject_duplicate_central_names(zip_path)?;
    let mut archive = open_zip(zip_path)?;
    let entry = archive
        .by_name(MANIFEST_ENTRY)
        .map_err(|_| BackupError::Unsupported("The archive has no manifest.".to_string()))?;
    if entry.size() > MAX_MANIFEST_BYTES {
        return Err(BackupError::Unsupported(
            "The archive manifest is too large.".to_string(),
        ));
    }
    let mut raw = Vec::with_capacity(entry.size() as usize);
    entry
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|error| io_context("Could not read the archive manifest", error))?;
    if raw.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(BackupError::Unsupported(
            "The archive manifest is too large.".to_string(),
        ));
    }
    let manifest: BackupManifest = serde_json::from_slice(&raw).map_err(|_| {
        BackupError::Unsupported("The archive manifest is not valid JSON.".to_string())
    })?;
    if manifest.format != super::BACKUP_FORMAT {
        return Err(BackupError::Unsupported(
            "The archive was not produced by mausVoice.".to_string(),
        ));
    }
    if manifest.format_version > super::BACKUP_FORMAT_VERSION {
        return Err(BackupError::Unsupported(format!(
            "This backup uses format version {}, which this version of mausVoice cannot restore. Update the app and try again.",
            manifest.format_version
        )));
    }
    if manifest.min_restore_version > super::BACKUP_FORMAT_VERSION {
        return Err(BackupError::Unsupported(
            "This backup requires a newer version of mausVoice to restore.".to_string(),
        ));
    }
    Ok(manifest)
}

type DeclaredEntries<'a> = std::collections::HashMap<&'a str, (&'a u64, &'a str)>;

struct ExtractionState {
    seen: HashSet<String>,
    seen_folded: HashSet<String>,
    extracted_total: u64,
    processed: u64,
    next_report: u64,
    declared_total: u64,
}

fn declared_entries(manifest: &BackupManifest) -> BackupResult<(DeclaredEntries<'_>, u64)> {
    if manifest.entries.len() > MAX_ARCHIVE_ENTRIES {
        return Err(BackupError::Unsupported(
            "The archive contains too many files.".to_string(),
        ));
    }
    let declared_total = manifest
        .entries
        .iter()
        .try_fold(0u64, |total, entry| total.checked_add(entry.size))
        .ok_or_else(|| {
            BackupError::Unsupported("The archive declares an invalid total size.".to_string())
        })?;
    if declared_total > MAX_UNCOMPRESSED_BYTES {
        return Err(BackupError::Unsupported(
            "The archive expands beyond the supported size limit.".to_string(),
        ));
    }
    let declared: DeclaredEntries = manifest
        .entries
        .iter()
        .map(|entry| (entry.path.as_str(), (&entry.size, entry.sha256.as_str())))
        .collect();
    if declared.len() != manifest.entries.len() {
        return Err(BackupError::Unsupported(
            "The archive manifest lists the same file twice.".to_string(),
        ));
    }
    Ok((declared, declared_total))
}

/// ZIP 2.4.2 keys entries by name, so a repeated central-directory record is
/// dropped before `ZipArchive` can report it. Read the central directory first
/// and reject a repeated name from the raw records.
fn reject_duplicate_central_names(zip_path: &Path) -> BackupResult<()> {
    let mut file = File::open(zip_path)
        .map_err(|error| io_context("Could not open the decrypted archive", error))?;
    let file_len = file
        .metadata()
        .map_err(|error| io_context("Could not inspect the decrypted archive", error))?
        .len();
    let tail_len = file_len.min(66_000);
    file.seek(SeekFrom::Start(file_len - tail_len))
        .map_err(|error| io_context("Could not read the decrypted archive", error))?;
    let mut tail = vec![0u8; tail_len as usize];
    file.read_exact(&mut tail)
        .map_err(|error| io_context("Could not read the decrypted archive", error))?;
    if tail.len() < 22 {
        return Ok(());
    }
    let mut eocd = None;
    for position in (0..=tail.len().saturating_sub(22)).rev() {
        if &tail[position..position + 4] == b"PK\x05\x06" {
            let comment_len =
                u16::from_le_bytes([tail[position + 20], tail[position + 21]]) as usize;
            if position + 22 + comment_len == tail.len() {
                eocd = Some(position);
                break;
            }
        }
    }
    let Some(eocd) = eocd else {
        return Ok(());
    };
    let eocd_offset = file_len - tail_len + eocd as u64;
    let read_u16 =
        |bytes: &[u8], offset: usize| u16::from_le_bytes([bytes[offset], bytes[offset + 1]]) as u64;
    let read_u32 = |bytes: &[u8], offset: usize| {
        u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as u64
    };
    let mut entries = read_u16(&tail, eocd + 10);
    let mut directory_offset = read_u32(&tail, eocd + 16);
    if entries == u16::MAX as u64 || directory_offset == u32::MAX as u64 {
        if eocd_offset < 20 {
            return Ok(());
        }
        file.seek(SeekFrom::Start(eocd_offset - 20))
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
        let mut locator = [0u8; 20];
        file.read_exact(&mut locator)
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
        if &locator[..4] != b"PK\x06\x07" {
            return Ok(());
        }
        let zip64_offset = u64::from_le_bytes(locator[8..16].try_into().unwrap());
        file.seek(SeekFrom::Start(zip64_offset))
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
        let mut zip64 = [0u8; 56];
        file.read_exact(&mut zip64)
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
        if &zip64[..4] != b"PK\x06\x06" {
            return Ok(());
        }
        entries = u64::from_le_bytes(zip64[32..40].try_into().unwrap());
        directory_offset = u64::from_le_bytes(zip64[48..56].try_into().unwrap());
    }
    if entries > (MAX_ARCHIVE_ENTRIES + 1) as u64 {
        return Err(BackupError::Unsupported(
            "The archive contains too many files.".to_string(),
        ));
    }
    file.seek(SeekFrom::Start(directory_offset))
        .map_err(|error| io_context("Could not read the decrypted archive", error))?;
    let mut seen = HashSet::new();
    let mut metadata_bytes = 0u64;
    for _ in 0..entries {
        let mut header = [0u8; 46];
        if file.read_exact(&mut header).is_err() || &header[..4] != b"PK\x01\x02" {
            return Ok(());
        }
        let name_len = u16::from_le_bytes([header[28], header[29]]) as u64;
        let extra_len = u16::from_le_bytes([header[30], header[31]]) as u64;
        let comment_len = u16::from_le_bytes([header[32], header[33]]) as u64;
        if name_len > MAX_CENTRAL_NAME_BYTES {
            return Err(BackupError::Unsupported(
                "The archive contains a file name that is too long.".to_string(),
            ));
        }
        metadata_bytes = metadata_bytes.saturating_add(name_len + extra_len + comment_len);
        if metadata_bytes > MAX_CENTRAL_METADATA_BYTES {
            return Err(BackupError::Unsupported(
                "The archive directory is larger than this version of mausVoice supports."
                    .to_string(),
            ));
        }
        let mut name = vec![0u8; name_len as usize];
        file.read_exact(&mut name)
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
        let name = String::from_utf8_lossy(&name)
            .nfc()
            .collect::<String>()
            .to_lowercase();
        if !seen.insert(name) {
            return Err(BackupError::Unsupported(
                "The archive contains the same file twice.".to_string(),
            ));
        }
        file.seek(SeekFrom::Current((extra_len + comment_len) as i64))
            .map_err(|error| io_context("Could not read the decrypted archive", error))?;
    }
    Ok(())
}

/// The writer always starts the ZIP at offset zero. Pin that offset so a
/// crafted file cannot make the parser scan for a directory that is not there.
fn open_zip(zip_path: &Path) -> BackupResult<ZipArchive<File>> {
    let file = File::open(zip_path)
        .map_err(|error| io_context("Could not open the decrypted archive", error))?;
    let archive = ZipArchive::with_config(
        Config {
            archive_offset: ArchiveOffset::Known(0),
        },
        file,
    )
    .map_err(|_| {
        BackupError::Unsupported("The archive payload is not a valid ZIP file.".to_string())
    })?;
    if archive.len() > MAX_ARCHIVE_ENTRIES + 1 {
        return Err(BackupError::Unsupported(
            "The archive contains too many files.".to_string(),
        ));
    }
    Ok(archive)
}

fn record_entry_name(name: &str, state: &mut ExtractionState) -> BackupResult<()> {
    let folded = name.nfc().collect::<String>().to_lowercase();
    if !state.seen.insert(name.to_string()) || !state.seen_folded.insert(folded) {
        return Err(BackupError::Unsupported(
            "The archive contains the same file twice.".to_string(),
        ));
    }
    Ok(())
}

fn validate_entry_metadata<'a, R: Read>(
    entry: &zip::read::ZipFile<'_, R>,
    name: &str,
    declared: &DeclaredEntries<'a>,
) -> BackupResult<(u64, &'a str)> {
    let Some((declared_size, declared_hash)) = declared.get(name) else {
        return Err(BackupError::Unsupported(format!(
            "The archive contains an entry the manifest does not describe: {name}"
        )));
    };
    if entry.size() > MAX_SINGLE_ENTRY_BYTES || entry.size() != **declared_size {
        return Err(BackupError::Unsupported(format!(
            "The archive entry {name} has an unexpected size."
        )));
    }
    if let Some(mode) = entry.unix_mode() {
        let kind = mode & 0o170000;
        if kind == 0o120000 {
            return Err(BackupError::Unsupported(format!(
                "The archive entry {name} is a symbolic link, which is not supported."
            )));
        }
        if kind != 0 && kind != 0o100000 {
            return Err(BackupError::Unsupported(format!(
                "The archive entry {name} is not a regular file."
            )));
        }
    }
    Ok((**declared_size, *declared_hash))
}

#[allow(clippy::too_many_arguments)]
fn copy_entry_to_staging<R: Read>(
    entry: &mut zip::read::ZipFile<'_, R>,
    name: &str,
    destination: &Path,
    declared_size: u64,
    declared_hash: &str,
    state: &mut ExtractionState,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64, u64),
) -> BackupResult<()> {
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| io_context("Could not prepare the restore staging area", error))?;
    }
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| io_context("Could not write a restore staging file", error))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    let mut entry_processed = 0u64;
    loop {
        if cancelled() {
            return Err(BackupError::Cancelled);
        }
        let read = entry
            .read(&mut buffer)
            .map_err(|error| io_context("Could not read an archive entry", error))?;
        if read == 0 {
            break;
        }
        entry_processed = entry_processed.saturating_add(read as u64);
        if entry_processed > declared_size || entry_processed > MAX_SINGLE_ENTRY_BYTES {
            return Err(BackupError::Unsupported(format!(
                "The archive entry {name} is larger than its manifest entry."
            )));
        }
        hasher.update(&buffer[..read]);
        output
            .write_all(&buffer[..read])
            .map_err(|error| io_context("Could not write a restore staging file", error))?;
        state.processed += read as u64;
        if state.processed >= state.next_report {
            report(state.processed, state.declared_total);
            state.next_report = state.processed + PROGRESS_STEP_BYTES;
        }
    }
    if entry_processed != declared_size {
        return Err(BackupError::Unsupported(format!(
            "The archive entry {name} is smaller than its manifest entry."
        )));
    }
    let actual_hash = format!("{:x}", hasher.finalize());
    if actual_hash != declared_hash {
        return Err(BackupError::Unsupported(format!(
            "The archive entry {name} failed its integrity check."
        )));
    }
    Ok(())
}

fn extract_entry(
    archive: &mut ZipArchive<File>,
    index: usize,
    staging: &Path,
    declared: &DeclaredEntries<'_>,
    state: &mut ExtractionState,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64, u64),
) -> BackupResult<()> {
    if cancelled() {
        return Err(BackupError::Cancelled);
    }
    let mut entry = archive
        .by_index(index)
        .map_err(|error| io_context("Could not read an archive entry", error))?;
    let name = entry
        .name()
        .map_err(|error| io_context("Could not read the archive entry name", error))?
        .into_owned();
    if name == MANIFEST_ENTRY {
        return Ok(());
    }
    let components = validate_entry_path(&name)?;
    validate_contract_path(&components)?;
    record_entry_name(&name, state)?;
    let (declared_size, declared_hash) = validate_entry_metadata(&entry, &name, declared)?;
    state.extracted_total = state.extracted_total.saturating_add(entry.size());
    if state.extracted_total > MAX_UNCOMPRESSED_BYTES {
        return Err(BackupError::Unsupported(
            "The archive expands beyond the supported size limit.".to_string(),
        ));
    }
    let destination = staging.join(components.join("/"));
    copy_entry_to_staging(
        &mut entry,
        &name,
        &destination,
        declared_size,
        declared_hash,
        state,
        cancelled,
        report,
    )
}

/// Verify every archive entry against the manifest and write the payload into
/// `staging`. Nothing is written outside `staging`, and an entry that is not
/// part of the v1 contract is rejected rather than ignored.
pub fn extract_verified(
    zip_path: &Path,
    staging: &Path,
    manifest: &BackupManifest,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64, u64),
) -> BackupResult<()> {
    let (declared, declared_total) = declared_entries(manifest)?;
    reject_duplicate_central_names(zip_path)?;
    let mut archive = open_zip(zip_path)?;
    let mut state = ExtractionState {
        seen: HashSet::new(),
        seen_folded: HashSet::new(),
        extracted_total: 0,
        processed: 0,
        next_report: PROGRESS_STEP_BYTES,
        declared_total,
    };
    for index in 0..archive.len() {
        extract_entry(
            &mut archive,
            index,
            staging,
            &declared,
            &mut state,
            cancelled,
            report,
        )?;
    }
    for entry in &manifest.entries {
        if !state.seen.contains(&entry.path) {
            return Err(BackupError::Unsupported(format!(
                "The archive is missing the entry {}.",
                entry.path
            )));
        }
    }
    let mut listed_recordings = HashSet::new();
    for recording in &manifest.recordings {
        if !state.seen.contains(&recording.entry) {
            return Err(BackupError::Unsupported(format!(
                "The archive is missing the recording {}.",
                recording.entry
            )));
        }
        listed_recordings.insert(recording.entry.as_str());
    }
    for name in &state.seen {
        if name.starts_with(RECORDINGS_PREFIX) && !listed_recordings.contains(name.as_str()) {
            return Err(BackupError::Unsupported(format!(
                "The archive contains a recording the manifest does not list: {name}"
            )));
        }
    }
    report(state.processed, declared_total);
    Ok(())
}

fn validate_contract_path(components: &[&str]) -> BackupResult<()> {
    let path = components.join("/");
    if path == DATABASE_ENTRY
        || path == FRONTEND_STATE_ENTRY
        || path == FRONTEND_STORAGE_ENTRY
        || path == CREDENTIALS_ENTRY
    {
        return Ok(());
    }
    if let Some(name) = path.strip_prefix(RECORDINGS_PREFIX) {
        if components.len() == 3 && super::is_safe_component(name) {
            return Ok(());
        }
    }
    if let Some(name) = path.strip_prefix(MODELS_PREFIX) {
        if components.len() == 2 && super::is_safe_component(name) {
            return Ok(());
        }
    }
    if path.starts_with(ASSETS_PREFIX) && components.len() >= 3 {
        return Ok(());
    }
    Err(BackupError::Unsupported(format!(
        "The archive contains an entry outside the supported format: {path}"
    )))
}

pub fn read_staged_text(
    staging: &Path,
    entry: &str,
    max_bytes: u64,
) -> BackupResult<Option<String>> {
    let path = staging.join(entry);
    match std::fs::metadata(&path) {
        Ok(metadata) if metadata.len() > max_bytes => Err(BackupError::Unsupported(format!(
            "The archive entry {entry} is larger than the supported limit."
        ))),
        Ok(_) => std::fs::read_to_string(&path)
            .map(Some)
            .map_err(|error| io_context("Could not read a restored file", error)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_context("Could not read a restored file", error)),
    }
}

/// Copy one source file into an open ZIP entry while hashing the bytes that
/// were actually written.
pub fn copy_into_zip<W: Write>(
    source: &Path,
    writer: &mut W,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64),
) -> BackupResult<(u64, String)> {
    let file = File::open(source)
        .map_err(|error| io_context("Could not read a file for backup", error))?;
    copy_reader_into_zip(file, writer, cancelled, report)
}

/// Copy from an already opened, no-follow file handle into an open ZIP entry.
pub fn copy_reader_into_zip<R: Read, W: Write>(
    mut file: R,
    writer: &mut W,
    cancelled: &dyn Fn() -> bool,
    report: &mut dyn FnMut(u64),
) -> BackupResult<(u64, String)> {
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        if cancelled() {
            return Err(BackupError::Cancelled);
        }
        let read = file
            .read(&mut buffer)
            .map_err(|error| io_context("Could not read a file for backup", error))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        writer
            .write_all(&buffer[..read])
            .map_err(|error| io_context("Could not write a backup entry", error))?;
        size += read as u64;
        if size > super::MAX_SINGLE_ENTRY_BYTES {
            return Err(BackupError::Unsupported(
                "A file in this profile is larger than the backup format supports.".to_string(),
            ));
        }
        report(size);
    }
    Ok((size, format!("{:x}", hasher.finalize())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::system::backup::{
        BackupCounts, BackupManifest, DatabaseInfo, EntryRecord, IncludedCategories,
    };
    use std::path::PathBuf;

    fn manifest_for(entries: &[(&str, &[u8])]) -> BackupManifest {
        BackupManifest {
            format: crate::system::backup::BACKUP_FORMAT.to_string(),
            format_version: crate::system::backup::BACKUP_FORMAT_VERSION,
            min_restore_version: crate::system::backup::BACKUP_MIN_RESTORE_VERSION,
            app_version: "0.1.6".to_string(),
            source_platform: "linux".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            included: IncludedCategories {
                database: true,
                frontend: true,
                recordings: true,
                assets: true,
                models: false,
                credentials: true,
            },
            counts: BackupCounts::default(),
            database: DatabaseInfo {
                schema_version: 1,
                integrity: "ok".to_string(),
            },
            entries: entries
                .iter()
                .map(|(path, bytes)| EntryRecord {
                    path: path.to_string(),
                    size: bytes.len() as u64,
                    sha256: crate::system::backup::sha256_hex(bytes),
                })
                .collect(),
            recordings: Vec::new(),
            missing_recordings: Vec::new(),
            credential_issues: Vec::new(),
        }
    }

    fn write_fixture_zip(path: &Path, entries: &[(&str, &[u8])]) -> BackupManifest {
        let manifest = manifest_for(entries);
        let file = File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        for (name, bytes) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.start_file(MANIFEST_ENTRY, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        zip.finish().unwrap();
        manifest
    }

    fn encrypted_fixture(dir: &Path, entries: &[(&str, &[u8])]) -> (BackupManifest, PathBuf, u64) {
        let zip_path = dir.join("payload.zip");
        let manifest = write_fixture_zip(&zip_path, entries);
        let archive = dir.join("profile.mvbackup");
        let size = std::fs::metadata(&zip_path).unwrap().len();
        encrypt_file(
            &zip_path,
            &archive,
            "correct horse battery",
            size,
            &no_cancel,
            &mut ignore_progress,
        )
        .unwrap();
        (manifest, archive, size)
    }

    fn no_cancel() -> bool {
        false
    }

    fn ignore_progress(_: u64, _: u64) {}

    fn fixture(entries: &[(&str, &[u8])]) -> (tempfile::TempDir, PathBuf, BackupManifest) {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("payload.zip");
        let manifest = write_fixture_zip(&zip_path, entries);
        (dir, zip_path, manifest)
    }

    fn extract_fixture(zip_path: &Path, manifest: &BackupManifest) -> BackupResult<()> {
        let staging = zip_path.parent().unwrap().join("staging");
        std::fs::create_dir(&staging).unwrap();
        extract_verified(
            zip_path,
            &staging,
            manifest,
            &no_cancel,
            &mut ignore_progress,
        )
    }

    #[test]
    fn normalized_filename_aliases_are_rejected() {
        let mut state = ExtractionState {
            seen: HashSet::new(),
            seen_folded: HashSet::new(),
            extracted_total: 0,
            processed: 0,
            next_report: PROGRESS_STEP_BYTES,
            declared_total: 0,
        };

        record_entry_name("assets/storage/caf\u{e9}.bin", &mut state).unwrap();
        assert!(record_entry_name("assets/storage/cafe\u{301}.bin", &mut state).is_err());
    }

    #[test]
    fn encrypted_archive_round_trips_and_rejects_a_wrong_password() {
        let dir = tempfile::tempdir().unwrap();
        let (manifest, archive, size) = encrypted_fixture(
            dir.path(),
            &[
                (DATABASE_ENTRY, b"sqlite-bytes"),
                (FRONTEND_STATE_ENTRY, b"{\"state\":{}}"),
            ],
        );

        let decrypted = dir.path().join("decrypted.zip");
        let digest = decrypt_file(
            &archive,
            &decrypted,
            "correct horse battery",
            size,
            &no_cancel,
            &mut ignore_progress,
        )
        .unwrap();
        assert_eq!(
            digest,
            crate::system::backup::sha256_hex(&std::fs::read(&archive).unwrap())
        );
        let read = read_manifest(&decrypted).unwrap();
        assert_eq!(read.entries.len(), 2);

        let staging = dir.path().join("staging");
        std::fs::create_dir(&staging).unwrap();
        extract_verified(
            &decrypted,
            &staging,
            &read,
            &no_cancel,
            &mut ignore_progress,
        )
        .unwrap();
        assert_eq!(
            std::fs::read(staging.join(DATABASE_ENTRY)).unwrap(),
            b"sqlite-bytes"
        );
        assert_eq!(read.entries.len(), manifest.entries.len());

        let wrong = dir.path().join("wrong.zip");
        let result = decrypt_file(
            &archive,
            &wrong,
            "not the password",
            size,
            &no_cancel,
            &mut ignore_progress,
        );
        assert!(matches!(result, Err(BackupError::WrongPassword)));
    }

    #[test]
    fn corrupted_payload_reports_a_damaged_archive() {
        let dir = tempfile::tempdir().unwrap();
        let (_, archive, size) =
            encrypted_fixture(dir.path(), &[(DATABASE_ENTRY, b"sqlite-bytes")]);

        let mut bytes = std::fs::read(&archive).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        let corrupt = dir.path().join("corrupt.mvbackup");
        std::fs::write(&corrupt, bytes).unwrap();

        let result = decrypt_file(
            &corrupt,
            &dir.path().join("decrypted.zip"),
            "correct horse battery",
            size,
            &no_cancel,
            &mut ignore_progress,
        );
        match result {
            Err(BackupError::Unsupported(message)) => {
                assert!(message.contains("damaged"), "{message}");
            }
            other => panic!("expected a damaged-archive rejection, got {other:?}"),
        }
    }

    #[test]
    fn cancelling_during_encryption_returns_cancelled_instead_of_retrying() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("payload.zip");
        std::fs::write(&zip_path, vec![0u8; 1024 * 1024]).unwrap();
        let archive = dir.path().join("profile.mvbackup");
        let result = encrypt_file(
            &zip_path,
            &archive,
            "correct horse battery",
            1024 * 1024,
            &|| true,
            &mut ignore_progress,
        );
        assert!(matches!(result, Err(BackupError::Cancelled)));
    }

    #[test]
    fn rejects_paths_that_could_escape_the_staging_area() {
        let (dir, zip_path, manifest) = fixture(&[("../escape.txt", b"nope")]);
        let result = extract_fixture(&zip_path, &manifest);
        assert!(matches!(result, Err(BackupError::Unsupported(_))));
        assert!(!dir.path().join("escape.txt").exists());
    }

    #[test]
    fn rejects_entries_outside_the_v1_contract() {
        let (_dir, zip_path, manifest) = fixture(&[("secrets/passwords.txt", b"nope")]);
        let result = extract_fixture(&zip_path, &manifest);
        assert!(matches!(result, Err(BackupError::Unsupported(_))));
    }

    #[test]
    fn rejects_a_tampered_entry_hash() {
        let (_dir, zip_path, mut manifest) = fixture(&[(DATABASE_ENTRY, b"original")]);
        manifest.entries[0].sha256 = "0".repeat(64);
        let result = extract_fixture(&zip_path, &manifest);
        assert!(matches!(result, Err(BackupError::Unsupported(_))));
    }

    #[test]
    fn rejects_a_recording_the_manifest_does_not_list() {
        let (_dir, zip_path, manifest) = fixture(&[("media/recordings/extra.wav", b"audio")]);
        let result = extract_fixture(&zip_path, &manifest);
        assert!(matches!(result, Err(BackupError::Unsupported(_))));
    }

    #[test]
    fn duplicate_scan_ignores_a_file_too_small_for_an_end_record() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tiny.zip");
        std::fs::write(&path, b"PK").unwrap();
        assert!(reject_duplicate_central_names(&path).is_ok());
    }

    #[test]
    fn rejects_duplicate_names_in_the_raw_central_directory() {
        fn push_u16(bytes: &mut Vec<u8>, value: u16) {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        fn push_u32(bytes: &mut Vec<u8>, value: u32) {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("duplicate.zip");
        let name = b"media/recordings/same.wav";
        let mut bytes = Vec::new();
        push_u32(&mut bytes, 0x0403_4b50);
        push_u16(&mut bytes, 20);
        push_u16(&mut bytes, 0);
        push_u16(&mut bytes, 0);
        push_u16(&mut bytes, 0);
        push_u16(&mut bytes, 0);
        push_u32(&mut bytes, 0);
        push_u32(&mut bytes, 5);
        push_u32(&mut bytes, 5);
        push_u16(&mut bytes, name.len() as u16);
        push_u16(&mut bytes, 0);
        bytes.extend_from_slice(name);
        bytes.extend_from_slice(b"audio");
        let directory_offset = bytes.len() as u32;
        for _ in 0..2 {
            push_u32(&mut bytes, 0x0201_4b50);
            push_u16(&mut bytes, 20);
            push_u16(&mut bytes, 20);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u32(&mut bytes, 0);
            push_u32(&mut bytes, 5);
            push_u32(&mut bytes, 5);
            push_u16(&mut bytes, name.len() as u16);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u16(&mut bytes, 0);
            push_u32(&mut bytes, 0);
            push_u32(&mut bytes, 0);
            bytes.extend_from_slice(name);
        }
        let directory_size = bytes.len() as u32 - directory_offset;
        push_u32(&mut bytes, 0x0605_4b50);
        push_u16(&mut bytes, 0);
        push_u16(&mut bytes, 0);
        push_u16(&mut bytes, 2);
        push_u16(&mut bytes, 2);
        push_u32(&mut bytes, directory_size);
        push_u32(&mut bytes, directory_offset);
        push_u16(&mut bytes, 0);
        std::fs::write(&path, bytes).unwrap();
        assert!(matches!(
            super::reject_duplicate_central_names(&path),
            Err(BackupError::Unsupported(_))
        ));
    }

    #[test]
    fn rejects_a_symlink_entry() {
        let (_dir, zip_path, mut manifest) = fixture(&[]);
        let target = "target";
        manifest.entries.push(crate::system::backup::EntryRecord {
            path: "media/recordings/evil.wav".to_string(),
            size: target.len() as u64,
            sha256: crate::system::backup::sha256_hex(target.as_bytes()),
        });
        manifest
            .recordings
            .push(crate::system::backup::RecordingRecord {
                transcription_id: None,
                entry: "media/recordings/evil.wav".to_string(),
                size: target.len() as u64,
                sha256: crate::system::backup::sha256_hex(target.as_bytes()),
            });
        let file = File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        zip.add_symlink("media/recordings/evil.wav", target, options)
            .unwrap();
        zip.start_file(MANIFEST_ENTRY, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        zip.finish().unwrap();
        let result = extract_fixture(&zip_path, &manifest);
        match result {
            Err(BackupError::Unsupported(message)) => {
                assert!(message.contains("symbolic link"), "{message}");
            }
            other => panic!("expected a symlink rejection, got {other:?}"),
        }
    }

    #[test]
    fn rejects_a_future_format_version() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("payload.zip");
        let mut manifest = manifest_for(&[]);
        manifest.format_version = crate::system::backup::BACKUP_FORMAT_VERSION + 1;
        let file = File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.start_file(MANIFEST_ENTRY, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        zip.finish().unwrap();
        assert!(matches!(
            read_manifest(&zip_path),
            Err(BackupError::Unsupported(_))
        ));
    }

    #[test]
    fn safe_components_reject_traversal_and_windows_device_names() {
        assert!(crate::system::backup::is_safe_component("recording.wav"));
        assert!(!crate::system::backup::is_safe_component(".."));
        assert!(!crate::system::backup::is_safe_component("a/b"));
        assert!(!crate::system::backup::is_safe_component("a\\b"));
        assert!(!crate::system::backup::is_safe_component("CON"));
        assert!(!crate::system::backup::is_safe_component("name:stream"));
        assert!(crate::system::backup::validate_entry_path("media/recordings/a.wav").is_ok());
        assert!(crate::system::backup::validate_entry_path("/etc/passwd").is_err());
    }
}
