use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt, OpenOptionsSyncExt};
use cap_std::fs::{Dir, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;

pub fn write_diagnostics_archive_file(
    destination: &Path,
    logs_dir: &Path,
    diagnostics_info: &str,
) -> Result<(), String> {
    let parent = destination
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    // Staging or replacing a ZIP inside the directory being collected would
    // make the writer read its own partial output (or an older support bundle)
    // as a log. Compare resolved directories so ordinary symlink aliases do
    // not accidentally defeat the check.
    let logs_path = std::fs::canonicalize(logs_dir)
        .map_err(|err| format!("Failed to access logs directory: {err}"))?;
    let parent_path = std::fs::canonicalize(parent)
        .map_err(|err| format!("Failed to access export directory: {err}"))?;
    if logs_path == parent_path {
        return Err("Choose a destination outside the logs folder.".to_string());
    }
    write_staged_archive(destination, parent, |file| {
        write_diagnostics_archive(file, logs_dir, diagnostics_info).map(|_| ())
    })
}

fn write_staged_archive(
    destination: &Path,
    parent: &Path,
    write: impl FnOnce(&mut std::fs::File) -> Result<(), String>,
) -> Result<(), String> {
    let mut temporary = tempfile::Builder::new()
        .prefix(".mausvoice-diagnostics-")
        .tempfile_in(parent)
        .map_err(|err| format!("Failed to create temporary export: {err}"))?;
    write(temporary.as_file_mut())?;
    temporary
        .persist(destination)
        .map_err(|err| format!("Failed to save diagnostics export: {}", err.error))?;
    Ok(())
}

/// Write a diagnostics archive to an already-open destination. Invalid UTF-8
/// logs are replaced by a marker, not copied without sanitization.
pub fn write_diagnostics_archive<W: Write + Seek>(
    writer: W,
    logs_dir: &Path,
    diagnostics_info: &str,
) -> Result<W, String> {
    let mut zip = zip::ZipWriter::new(writer);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    zip.start_file("diagnostics.txt", options)
        .map_err(|err| err.to_string())?;
    zip.write_all(diagnostics_info.as_bytes())
        .map_err(|err| err.to_string())?;

    // Hold the selected directory while opening each leaf. In particular, do
    // not resolve a path after a separate is_file check: a link could be swapped
    // into place between the check and the read.
    let logs = Dir::open_ambient_dir(logs_dir, cap_std::ambient_authority())
        .map_err(|err| format!("Failed to open logs directory: {err}"))?;
    let entries = logs
        .entries()
        .map_err(|err| format!("Failed to read logs directory: {err}"))?;
    for entry in entries {
        let entry = entry.map_err(|err| format!("Failed to read log entry: {err}"))?;
        let kind = entry
            .file_type()
            .map_err(|err| format!("Failed to inspect log entry: {err}"))?;
        if kind.is_symlink() {
            return Err(
                "The logs folder contains a linked entry; remove it before exporting.".to_string(),
            );
        }
        if !kind.is_file() {
            continue;
        }
        let name = entry.file_name();
        let filename = name
            .to_str()
            .ok_or_else(|| "A log filename is not valid UTF-8.".to_string())?;
        if filename.chars().any(|ch| ch == '\\' || ch.is_control()) {
            return Err("A log filename cannot be safely included in the archive.".to_string());
        }
        let mut file = open_log_no_follow(&logs, &name)
            .map_err(|err| format!("Failed to open log safely: {err}"))?;
        let mut raw = Vec::new();
        file.read_to_end(&mut raw)
            .map_err(|err| format!("Failed to read log: {err}"))?;
        let content = crate::utils::log_sanitizer::sanitize_log_bytes_for_export(&raw);
        zip.start_file(format!("logs/{filename}"), options)
            .map_err(|err| err.to_string())?;
        zip.write_all(content.as_bytes())
            .map_err(|err| err.to_string())?;
    }

    zip.finish().map_err(|err| err.to_string())
}

// Verify the opened handle, not only the directory entry. nonblock avoids a
// hang if an entry was replaced by a FIFO between enumeration and open.
fn open_log_no_follow(dir: &Dir, name: &std::ffi::OsStr) -> std::io::Result<std::fs::File> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No).nonblock(true);
    let file = dir.open_with(name, &options)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "linked or non-regular log",
        ));
    }
    let file = file.into_std();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "reparse-point log",
            ));
        }
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    #[cfg(unix)]
    #[test]
    fn no_follow_open_rejects_leaf_swapped_after_enumeration() {
        let root = tempfile::tempdir().unwrap();
        let logs_path = root.path().join("logs");
        std::fs::create_dir_all(&logs_path).unwrap();
        let log = logs_path.join("active.log");
        std::fs::write(&log, b"legitimate log").unwrap();
        let secret = logs_path.join("different.log");
        std::fs::write(&secret, b"private external text").unwrap();
        let logs = Dir::open_ambient_dir(&logs_path, cap_std::ambient_authority()).unwrap();
        let entry = logs
            .entries()
            .unwrap()
            .map(Result::unwrap)
            .find(|entry| entry.file_name() == "active.log")
            .unwrap();
        assert!(entry.file_type().unwrap().is_file());
        let name = entry.file_name();
        std::fs::remove_file(&log).unwrap();
        std::os::unix::fs::symlink("different.log", &log).unwrap();
        assert!(open_log_no_follow(&logs, &name).is_err());
    }

    #[test]
    fn empty_log_directory_is_a_valid_diagnostics_only_export() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let destination = root.path().join("support.zip");
        write_diagnostics_archive_file(&destination, &logs, "details").unwrap();
        let archive = zip::ZipArchive::new(std::fs::File::open(destination).unwrap()).unwrap();
        assert_eq!(archive.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_log_symlink_to_external_file_without_replacing_destination() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let secret = root.path().join("outside.txt");
        std::fs::write(&secret, b"private external text").unwrap();
        std::os::unix::fs::symlink(&secret, logs.join("linked.log")).unwrap();
        let destination = root.path().join("support.zip");
        std::fs::write(&destination, b"existing archive").unwrap();
        let result = write_diagnostics_archive_file(&destination, &logs, "details");
        assert!(result.is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"existing archive");
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_archive_unsafe_backslash_log_name() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join(r"..\secret.txt"), b"data").unwrap();
        let result =
            write_diagnostics_archive_file(&root.path().join("support.zip"), &logs, "details");
        assert!(result.is_err());
        assert!(!root.path().join("support.zip").exists());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_non_utf8_log_filename_instead_of_making_duplicate_unknown_entries() {
        use std::os::unix::ffi::OsStringExt;
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join(std::ffi::OsString::from_vec(vec![0xff])), b"data").unwrap();
        let result =
            write_diagnostics_archive_file(&root.path().join("support.zip"), &logs, "details");
        assert!(result.is_err());
        assert!(!root.path().join("support.zip").exists());
    }

    #[test]
    fn refuses_destination_in_log_directory_without_modifying_it() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("support.zip");
        std::fs::write(&destination, b"original").unwrap();
        let result = write_diagnostics_archive_file(&destination, root.path(), "account details");
        assert!(result.is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_destination_through_an_alias_of_log_directory() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let alias = root.path().join("alias");
        std::os::unix::fs::symlink(&logs, &alias).unwrap();
        let result = write_diagnostics_archive_file(&alias.join("support.zip"), &logs, "details");
        assert!(result.is_err());
        assert!(!logs.join("support.zip").exists());
        assert_eq!(std::fs::read_dir(logs).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn successful_export_replaces_destination_symlink_not_its_target() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let target = root.path().join("do-not-overwrite.txt");
        std::fs::write(&target, b"existing private data").unwrap();
        let destination = root.path().join("support.zip");
        std::os::unix::fs::symlink(&target, &destination).unwrap();
        write_diagnostics_archive_file(&destination, &logs, "details").unwrap();
        assert_eq!(std::fs::read(target).unwrap(), b"existing private data");
        assert!(!std::fs::symlink_metadata(&destination)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(zip::ZipArchive::new(std::fs::File::open(destination).unwrap()).is_ok());
    }

    #[test]
    fn successful_export_replaces_destination_with_readable_archive() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("log.txt"), b"Safe log entry").unwrap();
        let destination = root.path().join("support.zip");
        std::fs::write(&destination, b"old file").unwrap();
        write_diagnostics_archive_file(&destination, &logs, "account details").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&destination).unwrap()).unwrap();
        let mut content = String::new();
        archive
            .by_name("logs/log.txt")
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert_eq!(content, "Safe log entry");
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 2);
    }

    #[test]
    fn failed_export_does_not_create_a_destination_or_leave_a_temporary_file() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("support.zip");
        let result = write_diagnostics_archive_file(
            &destination,
            &root.path().join("missing"),
            "account details",
        );
        assert!(result.is_err());
        assert!(!destination.exists());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    }

    #[test]
    fn write_failure_after_partial_output_preserves_destination_and_cleans_stage() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("support.zip");
        std::fs::write(&destination, b"existing contents").unwrap();
        let result = write_staged_archive(&destination, root.path(), |file| {
            file.write_all(b"partial sensitive data").unwrap();
            Err("synthetic write failure".to_string())
        });
        assert_eq!(result.unwrap_err(), "synthetic write failure");
        assert_eq!(std::fs::read(&destination).unwrap(), b"existing contents");
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn publish_failure_cleans_stage_without_modifying_destination_directory() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("existing-directory");
        std::fs::create_dir_all(&destination).unwrap();
        let result = write_staged_archive(&destination, root.path(), |file| {
            file.write_all(b"synthetic archive").unwrap();
            Ok(())
        });
        assert!(result.is_err());
        assert!(destination.is_dir());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn failed_export_does_not_clobber_existing_destination() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("support.zip");
        std::fs::write(&destination, b"existing contents").unwrap();
        let result = write_diagnostics_archive_file(
            &destination,
            &root.path().join("missing"),
            "account details",
        );
        assert!(result.is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"existing contents");
    }

    #[test]
    fn missing_log_directory_must_not_produce_success() {
        let root = tempfile::tempdir().unwrap();
        let result = write_diagnostics_archive(
            Cursor::new(Vec::new()),
            &root.path().join("missing"),
            "account details",
        );
        assert!(
            result.is_err(),
            "missing logs must not be reported as a complete export"
        );
    }

    fn archived_log_named(name: &str, input: &str) -> String {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join(name), input).unwrap();
        let bytes = write_diagnostics_archive(Cursor::new(Vec::new()), root.path(), "details")
            .unwrap()
            .into_inner();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut content = String::new();
        archive
            .by_name(&format!("logs/{name}"))
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        content
    }

    #[test]
    fn archive_redacts_a_truncated_transcript_through_the_next_record_shaped_line() {
        // The payload never closes, so a line that looks like a new log record
        // is still payload text and has to stay redacted with it.
        let content = archived_log_named(
            "truncated.txt",
            "[2024-01-15][14:30:45.123][DEBUG][webview] Received transcript: {\"preview\":\"private head\nprivate continuation\n[2024-01-15][14:30:46.000][INFO][webview] Safe record",
        );
        assert!(!content.contains("private head"));
        assert!(!content.contains("private continuation"));
        assert!(!content.contains("Safe record"));
    }

    #[test]
    fn archive_keeps_the_record_after_a_closed_transcript_payload() {
        let content = archived_log_named(
            "closed.txt",
            "[2024-01-15][14:30:45.123][DEBUG][webview] Received transcript: {\"preview\":\"private head\"}\n[2024-01-15][14:30:46.000][INFO][webview] Safe record",
        );
        assert!(!content.contains("private head"));
        assert!(content.contains("Safe record"));
    }

    #[test]
    fn archive_sanitizes_text_and_replaces_invalid_utf8_without_copying_raw_bytes() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("text.log"),
            b"Processed transcript: private text\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("bad.log"),
            b"Processed transcript: secret ascii\n\xff",
        )
        .unwrap();
        std::fs::create_dir_all(dir.path().join("subdirectory")).unwrap();

        let bytes =
            write_diagnostics_archive(Cursor::new(Vec::new()), dir.path(), "account details")
                .unwrap()
                .into_inner();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(archive.len(), 3);
        let mut content = String::new();
        archive
            .by_name("diagnostics.txt")
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert_eq!(content, "account details");
        content.clear();
        archive
            .by_name("logs/text.log")
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert!(content.contains("[REDACTED]"));
        assert!(!content.contains("private text"));
        content.clear();
        archive
            .by_name("logs/bad.log")
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert!(content.contains("omitted"));
        assert!(!content.contains("secret ascii"));
    }
}
