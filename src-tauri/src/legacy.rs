//! One-time carry-over of the library from the app's previous identity ("Video Organizer").
use std::io;
use std::path::Path;

/// App-data folder name used before the rename to Cinedex.
pub const LEGACY_DIR_NAME: &str = "com.videoorganizer.app";

/// If `data_dir` has no library yet but the legacy folder next to it does, copy the database
/// (with its WAL files) and thumbnails over. The legacy folder is left untouched as a backup.
/// Returns whether anything was copied.
pub fn import_library(data_dir: &Path) -> io::Result<bool> {
    let Some(legacy) = data_dir.parent().map(|p| p.join(LEGACY_DIR_NAME)) else { return Ok(false) };
    if legacy == data_dir || data_dir.join("library.db").exists() || !legacy.join("library.db").is_file() {
        return Ok(false);
    }
    std::fs::create_dir_all(data_dir)?;
    // Copy the WAL alongside the database so recent writes that weren't checkpointed survive.
    for name in ["library.db-wal", "library.db-shm", "library.db"] {
        let src = legacy.join(name);
        if src.is_file() {
            std::fs::copy(&src, data_dir.join(name))?;
        }
    }
    let thumbs = legacy.join("thumbs");
    if thumbs.is_dir() {
        let dest = data_dir.join("thumbs");
        std::fs::create_dir_all(&dest)?;
        for entry in std::fs::read_dir(&thumbs)?.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_file()) {
                std::fs::copy(entry.path(), dest.join(entry.file_name()))?;
            }
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_library_once_and_keeps_the_original() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join(LEGACY_DIR_NAME);
        std::fs::create_dir_all(legacy.join("thumbs")).unwrap();
        std::fs::write(legacy.join("library.db"), b"db").unwrap();
        std::fs::write(legacy.join("library.db-wal"), b"wal").unwrap();
        std::fs::write(legacy.join("thumbs/abc.jpg"), b"jpg").unwrap();

        let new = root.path().join("com.cinedex.app");
        assert!(import_library(&new).unwrap());
        assert_eq!(std::fs::read(new.join("library.db")).unwrap(), b"db");
        assert_eq!(std::fs::read(new.join("library.db-wal")).unwrap(), b"wal");
        assert_eq!(std::fs::read(new.join("thumbs/abc.jpg")).unwrap(), b"jpg");
        assert!(legacy.join("library.db").exists(), "original kept as a backup");

        // Never overwrites a library that already exists.
        std::fs::write(new.join("library.db"), b"newer").unwrap();
        assert!(!import_library(&new).unwrap());
        assert_eq!(std::fs::read(new.join("library.db")).unwrap(), b"newer");
    }

    #[test]
    fn does_nothing_without_a_legacy_library() {
        let root = tempfile::tempdir().unwrap();
        let new = root.path().join("com.cinedex.app");
        assert!(!import_library(&new).unwrap());
        assert!(!new.exists());
    }
}
