//! Library backups: consistent snapshots of the database (labels, history, watchlist,
//! favorites, settings). Thumbnails aren't included; they regenerate on demand.
use crate::db::migrations;
use crate::error::{Error, Result};
use chrono::{DateTime, Local, Utc};
use rusqlite::{Connection, DatabaseName, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Automatic backups kept in the backups folder.
pub const AUTO_KEEP: usize = 5;
const AUTO_EVERY: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub videos: i64,
    pub labels: i64,
    pub labelled: i64,
    pub watchlist: i64,
    pub history: i64,
    pub favorites: i64,
    /// When the backup file was written (RFC 3339), if known.
    pub created: Option<String>,
}

fn count(conn: &Connection, table: &str) -> i64 {
    // Older backups may predate a table (e.g. the watchlist); count those as empty.
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap_or(0)
}

pub fn summarize(conn: &Connection) -> BackupSummary {
    BackupSummary {
        videos: count(conn, "videos"),
        labels: count(conn, "tags"),
        labelled: count(conn, "video_tags"),
        watchlist: count(conn, "watchlist"),
        history: count(conn, "watch_history"),
        favorites: count(conn, "favorite_folders"),
        created: None,
    }
}

fn modified_rfc3339(path: &Path) -> Option<String> {
    let t = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    Some(DateTime::<Utc>::from(t).to_rfc3339())
}

/// Write a consistent copy of the live database to `dest` (replacing any file there).
pub fn snapshot(conn: &Connection, dest: &Path) -> Result<BackupSummary> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if dest.exists() {
        std::fs::remove_file(dest)?;
    }
    conn.execute("VACUUM INTO ?1", [dest.to_string_lossy()])?;
    Ok(BackupSummary { created: modified_rfc3339(dest), ..summarize(conn) })
}

/// Check that `path` is a Cinedex library this version can read, and describe its contents.
pub fn inspect(path: &Path) -> Result<BackupSummary> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| Error::msg("That file couldn't be opened as a Cinedex backup"))?;
    let has = |table: &str| -> bool {
        conn.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table], |_| Ok(()))
            .is_ok()
    };
    if !has("videos") || !has("tags") {
        return Err(Error::msg("That file isn't a Cinedex backup"));
    }
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version as usize > migrations::latest_version() {
        return Err(Error::msg("That backup was made by a newer version of Cinedex"));
    }
    Ok(BackupSummary { created: modified_rfc3339(path), ..summarize(&conn) })
}

/// Replace the live library with the backup at `src`, after saving the current library into
/// `safety_dir`. Older backups are migrated forward. Returns the safety copy's path.
pub fn restore(conn: &mut Connection, src: &Path, safety_dir: &Path) -> Result<PathBuf> {
    inspect(src)?;
    let stamp = Local::now().format("%Y-%m-%d_%H-%M-%S");
    let safety = safety_dir.join(format!("before-restore-{stamp}.db"));
    snapshot(conn, &safety)?;
    conn.restore(DatabaseName::Main, src, None::<fn(rusqlite::backup::Progress)>)?;
    migrations::run(conn)?;
    Ok(safety)
}

/// Automatic backups in `dir`, newest first.
pub fn list_auto(dir: &Path) -> Vec<(PathBuf, SystemTime)> {
    let mut found: Vec<(PathBuf, SystemTime)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            n.starts_with("auto-") && n.ends_with(".db")
        })
        .filter_map(|e| Some((e.path(), e.metadata().ok()?.modified().ok()?)))
        .collect();
    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    found
}

/// Take a weekly automatic backup if the newest one is older than a week, keeping the last
/// [`AUTO_KEEP`]. Returns the new backup's path, if one was made.
pub fn auto_backup(conn: &Connection, dir: &Path, now: SystemTime) -> Result<Option<PathBuf>> {
    let existing = list_auto(dir);
    let due = existing
        .first()
        .map_or(true, |(_, t)| now.duration_since(*t).map_or(false, |age| age >= AUTO_EVERY));
    if !due {
        return Ok(None);
    }
    let stamp = DateTime::<Local>::from(now).format("%Y-%m-%d_%H-%M-%S");
    let path = dir.join(format!("auto-{stamp}.db"));
    snapshot(conn, &path)?;
    for (old, _) in list_auto(dir).into_iter().skip(AUTO_KEEP) {
        let _ = std::fs::remove_file(old);
    }
    Ok(Some(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    fn library_with_data(path: &Path) -> Connection {
        let conn = crate::db::open(path).unwrap();
        let v = upsert_video(&conn, "fp", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00');
             INSERT INTO video_tags VALUES ({v},1);
             INSERT INTO watch_history(video_id, started_at) VALUES ({v},'t');
             INSERT INTO watchlist(video_id, position, added_at) VALUES ({v},0,'t');
             INSERT INTO favorite_folders(path,label) VALUES ('D:\\','D');"
        ))
        .unwrap();
        conn
    }

    #[test]
    fn snapshot_inspect_and_restore_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let live = library_with_data(&dir.path().join("library.db"));
        let backup = dir.path().join("out").join("backup.db");
        let made = snapshot(&live, &backup).unwrap();
        assert_eq!(
            (made.videos, made.labels, made.labelled, made.watchlist, made.history, made.favorites),
            (1, 1, 1, 1, 1, 1)
        );
        assert_eq!(inspect(&backup).unwrap().labels, 1);

        // A different, emptier library gets the backup restored into it.
        let mut other = crate::db::open(&dir.path().join("other.db")).unwrap();
        other.execute("INSERT INTO tags(name,color) VALUES ('Old','#000')", []).unwrap();
        let safety = restore(&mut other, &backup, &dir.path().join("safety")).unwrap();
        assert_eq!(summarize(&other).labelled, 1);
        let name: String = other.query_row("SELECT name FROM tags", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "Anime");
        // The library that was replaced is kept.
        assert_eq!(inspect(&safety).unwrap().labels, 1);
        let old: String = Connection::open(&safety).unwrap().query_row("SELECT name FROM tags", [], |r| r.get(0)).unwrap();
        assert_eq!(old, "Old");
    }

    #[test]
    fn old_backups_are_migrated_and_bad_files_rejected() {
        let dir = tempfile::tempdir().unwrap();
        // A backup from before the watchlist existed (schema v1).
        let old = dir.path().join("v1.db");
        {
            let c = Connection::open(&old).unwrap();
            c.execute_batch(migrations::first_migration()).unwrap();
            c.execute_batch("PRAGMA user_version = 1; INSERT INTO tags(name,color) VALUES ('X','#fff');").unwrap();
        }
        assert_eq!(inspect(&old).unwrap().watchlist, 0);
        let mut live = crate::db::open(&dir.path().join("library.db")).unwrap();
        restore(&mut live, &old, dir.path()).unwrap();
        let v: i64 = live.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, migrations::latest_version(), "migrated forward");
        assert_eq!(summarize(&live).watchlist, 0);

        let junk = dir.path().join("notes.txt");
        std::fs::write(&junk, b"hello").unwrap();
        assert!(inspect(&junk).is_err());
        let empty = dir.path().join("empty.db");
        Connection::open(&empty).unwrap().execute_batch("CREATE TABLE t(x)").unwrap();
        assert!(inspect(&empty).is_err(), "not a Cinedex library");
    }

    #[test]
    fn automatic_backups_are_weekly_and_pruned() {
        let dir = tempfile::tempdir().unwrap();
        let live = library_with_data(&dir.path().join("library.db"));
        let backups = dir.path().join("backups");
        let now = SystemTime::now();
        assert!(auto_backup(&live, &backups, now).unwrap().is_some(), "first run backs up");
        assert!(auto_backup(&live, &backups, now).unwrap().is_none(), "not again within a week");

        // Pretend weeks pass: each run is due, and only the newest AUTO_KEEP survive.
        for week in 1..=7u64 {
            let later = now + Duration::from_secs(week * 8 * 24 * 60 * 60);
            for (p, _) in list_auto(&backups) {
                let f = std::fs::File::options().write(true).open(&p).unwrap();
                f.set_modified(later - Duration::from_secs(8 * 24 * 60 * 60)).unwrap();
            }
            assert!(auto_backup(&live, &backups, later).unwrap().is_some());
        }
        assert_eq!(list_auto(&backups).len(), AUTO_KEEP);
    }
}
