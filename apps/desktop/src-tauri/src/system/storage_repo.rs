use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

use base64::{engine::general_purpose, Engine as _};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt, OpenOptionsSyncExt};
use cap_std::fs::{Dir, OpenOptions};
use tauri::AppHandle;

use crate::system::{audio_store, paths::STORAGE_DIR_NAME};

/// Local repository for app-owned files such as app icons.
pub struct StorageRepo {
    base_dir: Dir,
    base_path: PathBuf,
}

impl StorageRepo {
    /// Opens the application's storage directory without following links.
    pub fn new(app: &AppHandle) -> io::Result<Self> {
        let base_path = crate::system::paths::storage_dir(app)?;
        let base_dir = audio_store::open_storage_dir(app)?;
        Ok(Self {
            base_dir,
            base_path,
        })
    }

    fn resolve_relative_path(&self, relative_path: &str) -> io::Result<PathBuf> {
        if relative_path.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Storage path cannot be empty",
            ));
        }

        let relative = Path::new(relative_path);
        if relative.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Absolute paths are not allowed in storage",
            ));
        }

        let mut normalized = PathBuf::new();
        for component in relative.components() {
            match component {
                Component::Normal(segment) => normalized.push(segment),
                Component::CurDir => {}
                Component::ParentDir => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "Storage paths must not traverse outside the storage root",
                    ));
                }
                Component::Prefix(_) | Component::RootDir => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "Storage paths must not contain root or prefix components",
                    ));
                }
            }
        }

        if normalized.components().next().is_none() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Storage path cannot be empty or only '.' components",
            ));
        }

        Ok(normalized)
    }

    /// Deletes the app-owned storage tree without traversing linked directories.
    pub fn clear_storage_data(app: &AppHandle) -> io::Result<()> {
        let app_data = audio_store::open_app_data_dir(app)?;
        clear_storage_data_at(&app_data)
    }

    /// Opens each parent component from a held handle, optionally creating
    /// missing ones, so a link swapped into the path cannot redirect a read or
    /// write outside the managed storage root.
    fn open_parent_dir(&self, parent: &Path, create: bool) -> io::Result<Dir> {
        let mut components = parent.components();
        let first = components.next().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Storage path has no parent")
        })?;
        let open = |dir: &Dir, name: &std::ffi::OsStr| {
            if create {
                audio_store::create_or_open_dir_no_follow(dir, name)
            } else {
                audio_store::open_dir_no_follow(dir, name)
            }
        };
        let mut dir = open(&self.base_dir, first.as_os_str())?;
        for component in components {
            dir = open(&dir, component.as_os_str())?;
        }
        Ok(dir)
    }

    fn open_target_for_write(&self, relative_path: &str) -> io::Result<std::fs::File> {
        let target_path = self.resolve_relative_path(relative_path)?;
        let name = target_path.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Storage path has no file")
        })?;
        let parent = target_path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty());
        let parent_dir = match parent {
            Some(parent) => Some(self.open_parent_dir(parent, true)?),
            None => None,
        };
        let dir = parent_dir.as_ref().unwrap_or(&self.base_dir);
        let mut options = OpenOptions::new();
        options
            .write(true)
            .create(true)
            .follow(FollowSymlinks::No)
            .nonblock(true);
        let target = dir.open_with(name, &options)?;
        let mut target = audio_store::into_proved_std_file(target, false, "write")?;
        target.set_len(0)?;
        target.seek(SeekFrom::Start(0))?;
        Ok(target)
    }

    /// Uploads bytes below the held storage capability, creating parent directories as needed.
    pub fn upload_data(&self, relative_path: &str, data: &[u8]) -> io::Result<()> {
        let mut target = self.open_target_for_write(relative_path)?;
        target.write_all(data)
    }

    /// Copies a file into the storage capability without holding it in memory.
    pub fn copy_file_in(&self, relative_path: &str, source: &mut std::fs::File) -> io::Result<()> {
        let mut target = self.open_target_for_write(relative_path)?;
        io::copy(source, &mut target)?;
        target.sync_all()
    }

    /// Flush a stored file and every directory entry created to hold it.
    pub fn sync_file(&self, relative_path: &str) -> io::Result<()> {
        let target = self.resolve_relative_path(relative_path)?;
        let name = target.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Storage path has no file")
        })?;
        let parent = target
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty());
        let parent_dir = match parent {
            Some(parent) => Some(self.open_parent_dir(parent, false)?),
            None => None,
        };
        let dir = parent_dir.as_ref().unwrap_or(&self.base_dir);
        let mut options = OpenOptions::new();
        options
            .write(true)
            .follow(FollowSymlinks::No)
            .nonblock(true);
        let file = dir.open_with(name, &options)?;
        audio_store::into_proved_std_file(file, false, "sync")?.sync_all()?;
        let mut current = target.parent();
        while let Some(dir) = current {
            if !dir.starts_with(&self.base_path) {
                break;
            }
            std::fs::File::open(dir)?.sync_all()?;
            if dir == self.base_path {
                break;
            }
            current = dir.parent();
        }
        Ok(())
    }

    /// List every regular file below the storage capability as a relative path.
    ///
    /// Backup must not follow links out of the managed root, so the walk reads
    /// each node's type from the capability and refuses links instead of
    /// resolving a path.
    pub fn list_files(&self) -> io::Result<Vec<PathBuf>> {
        let mut files = Vec::new();
        list_files_in(&self.base_dir, Path::new(""), &mut files)?;
        files.sort();
        Ok(files)
    }

    /// Open one stored file for reading without following a link.
    pub fn open_file_for_read(&self, relative_path: &str) -> io::Result<std::fs::File> {
        let target_path = self.resolve_relative_path(relative_path)?;
        let name = target_path.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Storage path has no file")
        })?;
        let parent = target_path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty());
        let parent_dir = match parent {
            Some(parent) => Some(self.open_parent_dir(parent, false)?),
            None => None,
        };
        let dir = parent_dir.as_ref().unwrap_or(&self.base_dir);
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No).nonblock(true);
        let file = dir.open_with(name, &options)?;
        audio_store::into_proved_std_file(file, false, "read")
    }

    pub fn file_size(&self, relative_path: &str) -> io::Result<u64> {
        Ok(self.open_file_for_read(relative_path)?.metadata()?.len())
    }

    /// Reads stored bytes and returns a data URL for the local file.
    pub fn get_download_url(&self, relative_path: &str) -> io::Result<String> {
        let mut file = self.open_file_for_read(relative_path)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let encoded = general_purpose::STANDARD.encode(&bytes);
        Ok(format!("data:application/octet-stream;base64,{encoded}"))
    }
}

fn list_files_in(dir: &Dir, prefix: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in dir.entries()? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let name = entry.file_name();
        let relative = prefix.join(&name);
        if file_type.is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!(
                    "Refusing to back up a linked managed storage node: {}",
                    relative.display()
                ),
            ));
        }
        if file_type.is_dir() {
            let child = audio_store::open_dir_no_follow(dir, &name)?;
            list_files_in(&child, &relative, files)?;
        } else if file_type.is_file() {
            files.push(relative);
        }
    }
    Ok(())
}

fn clear_storage_data_at(app_data: &Dir) -> io::Result<()> {
    let metadata = match app_data.symlink_metadata(STORAGE_DIR_NAME) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };

    if metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Refusing to clear a linked app storage directory",
        ));
    }

    if metadata.is_dir() {
        app_data.remove_dir_all(STORAGE_DIR_NAME)
    } else {
        app_data.remove_file(STORAGE_DIR_NAME)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestRoot(PathBuf);

    impl TestRoot {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "mausvoice-storage-repo-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("failed to create test root");
            Self(path)
        }

        fn open(&self) -> Dir {
            Dir::open_ambient_dir(&self.0, cap_std::ambient_authority())
                .expect("failed to open test directory capability")
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn test_repo() -> (TestRoot, StorageRepo) {
        let root = TestRoot::new();
        let storage = root.0.join(STORAGE_DIR_NAME);
        fs::create_dir_all(&storage).expect("failed to create storage directory");
        let base_dir = Dir::open_ambient_dir(&storage, cap_std::ambient_authority())
            .expect("failed to open storage directory capability");
        (
            root,
            StorageRepo {
                base_dir,
                base_path: storage,
            },
        )
    }

    #[test]
    fn rejects_empty_path() {
        let (_root, repo) = test_repo();
        assert!(repo.resolve_relative_path("").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_fifo_without_blocking_the_open() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;

        let (root, repo) = test_repo();
        let fifo = root.0.join(STORAGE_DIR_NAME).join("pipe");
        let path = CString::new(fifo.as_os_str().as_bytes()).expect("path has no nul");
        // SAFETY: the path is a valid C string and the mode is a plain literal.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);

        assert!(repo.open_file_for_read("pipe").is_err());
        assert!(repo.upload_data("pipe", b"asset").is_err());
    }

    #[test]
    fn rejects_absolute_paths() {
        let (_root, repo) = test_repo();
        assert!(repo.resolve_relative_path("/etc/passwd").is_err());
        #[cfg(windows)]
        assert!(repo.resolve_relative_path("C:\\Windows\\System32").is_err());
    }

    #[test]
    fn rejects_parent_traversal() {
        let (_root, repo) = test_repo();
        assert!(repo.resolve_relative_path("../secret").is_err());
        assert!(repo.resolve_relative_path("foo/../../bar").is_err());
        assert!(repo.resolve_relative_path("a/..").is_err());
        assert!(repo.resolve_relative_path("./..").is_err());
    }

    #[test]
    fn normalizes_nested_path_inside_base() {
        let (_root, repo) = test_repo();
        let resolved = repo
            .resolve_relative_path("audio/clip1.wav")
            .expect("valid nested path");
        assert_eq!(resolved, PathBuf::from("audio/clip1.wav"));
        assert_eq!(
            resolved.file_name().and_then(|name| name.to_str()),
            Some("clip1.wav")
        );
    }

    #[test]
    fn uploads_and_reads_files_below_the_storage_capability() {
        let (_root, repo) = test_repo();
        repo.upload_data("user/app-icons/editor.png", &[1, 2, 3])
            .expect("upload should succeed");
        let url = repo
            .get_download_url("user/app-icons/editor.png")
            .expect("download should succeed");
        assert_eq!(url, "data:application/octet-stream;base64,AQID");

        repo.upload_data("user/app-icons/editor.png", &[4])
            .expect("shorter upload should replace the file");
        let url = repo
            .get_download_url("user/app-icons/editor.png")
            .expect("download should succeed");
        assert_eq!(url, "data:application/octet-stream;base64,BA==");
    }

    #[test]
    fn reading_does_not_create_missing_parents() {
        let (root, repo) = test_repo();
        assert!(repo.open_file_for_read("missing/file.bin").is_err());
        assert!(!root.0.join(STORAGE_DIR_NAME).join("missing").exists());
    }

    #[test]
    fn copies_a_file_below_the_storage_capability() {
        let (root, repo) = test_repo();
        let source_path = root.0.join("source.bin");
        fs::write(&source_path, b"restored").expect("failed to write source fixture");
        let mut source = fs::File::open(&source_path).expect("failed to open source fixture");

        repo.copy_file_in("nested/copied.bin", &mut source)
            .expect("copy should succeed");

        let copied = root.0.join(STORAGE_DIR_NAME).join("nested/copied.bin");
        assert_eq!(fs::read(copied).expect("copied file"), b"restored");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_symlinked_parent_when_writing() {
        use std::os::unix::fs::symlink;

        let (root, repo) = test_repo();
        let storage = root.0.join(STORAGE_DIR_NAME);
        let outside = root.0.join("outside");
        fs::create_dir_all(&outside).expect("failed to create outside directory");
        symlink(&outside, storage.join("linked")).expect("failed to create parent symlink");
        let source_path = root.0.join("source.bin");
        fs::write(&source_path, b"restored").expect("failed to write source fixture");
        let mut source = fs::File::open(&source_path).expect("failed to open source fixture");

        assert!(repo.upload_data("linked/escape.bin", b"escape").is_err());
        assert!(repo.copy_file_in("linked/copied.bin", &mut source).is_err());
        assert!(!outside.join("escape.bin").exists());
        assert!(!outside.join("copied.bin").exists());
    }

    #[test]
    fn clears_app_storage_files_and_directories() {
        let root = TestRoot::new();
        let storage = root.0.join(STORAGE_DIR_NAME);
        fs::create_dir_all(storage.join("nested"))
            .expect("failed to create nested storage directory");
        fs::write(storage.join("nested/icon.png"), b"icon")
            .expect("failed to write storage fixture");

        clear_storage_data_at(&root.open()).expect("storage clear should succeed");

        assert!(!storage.exists());
    }

    #[cfg(unix)]
    #[test]
    fn clear_does_not_follow_symlinks_inside_storage() {
        use std::os::unix::fs::symlink;

        let root = TestRoot::new();
        let storage = root.0.join(STORAGE_DIR_NAME);
        let outside = root.0.join("outside");
        fs::create_dir_all(&storage).expect("failed to create storage directory");
        fs::create_dir_all(&outside).expect("failed to create outside directory");
        fs::write(outside.join("preserve.txt"), b"keep").expect("failed to write outside fixture");
        symlink(&outside, storage.join("linked")).expect("failed to create storage symlink");

        clear_storage_data_at(&root.open()).expect("storage clear should succeed");

        assert!(!storage.exists());
        assert_eq!(fs::read(outside.join("preserve.txt")).unwrap(), b"keep");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_symlinked_storage_root_without_touching_its_target() {
        use std::os::unix::fs::symlink;

        let root = TestRoot::new();
        let outside = root.0.join("outside");
        fs::create_dir_all(&outside).expect("failed to create outside directory");
        fs::write(outside.join("preserve.txt"), b"keep").expect("failed to write outside fixture");
        symlink(&outside, root.0.join(STORAGE_DIR_NAME)).expect("failed to create root symlink");

        let error = clear_storage_data_at(&root.open())
            .expect_err("a symlinked storage root must be rejected");

        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(outside.join("preserve.txt")).unwrap(), b"keep");
    }
}
