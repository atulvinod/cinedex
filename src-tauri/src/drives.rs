//! Which drives the library spans, offline snapshots & health, and fixing up letter changes.
use crate::commands::fs::Drive;
use crate::error::{Error, Result};
use crate::library::{forget_path, now, prune_pathless_orphans};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

/// `"D:"` for a Windows path, uppercased; `None` for anything else.
pub fn letter_of(path: &str) -> Option<String> {
    let b = path.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| path[..2].to_ascii_uppercase())
}

/// Validate a drive letter argument like `"e:"` or `"E:\"` into `"E:"`.
pub fn parse_letter(s: &str) -> Result<String> {
    let bare = s.trim_end_matches('\\');
    letter_of(bare).filter(|_| bare.len() == 2).ok_or_else(|| Error::msg(format!("Not a drive: {s}")))
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DriveUsage {
    pub letter: String,
    /// Last known volume label (persists while the drive is offline).
    pub label: Option<String>,
    /// Last known drive kind (`"fixed"`, `"removable"`, `"network"`).
    pub kind: Option<String>,
    /// Last known total capacity and free space in bytes (persists while offline).
    pub total_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
    /// RFC 3339 timestamp when this drive was last seen connected (or latest indexed video on it).
    pub last_seen: Option<String>,
    pub videos: usize,
    pub unwatched: usize,
    pub total_seconds: f64,
    pub unwatched_seconds: f64,
    /// Videos with no copy on any other drive.
    pub only_here: usize,
    /// Of those only here, how many carry labels.
    pub labelled_only_here: usize,
    pub total_size: u64,
    pub favorites: usize,
    pub watchlist: usize,
    pub connected: bool,
}

/// Persist volume label, capacity, free space, and current timestamp for connected drives.
pub fn record_snapshots(conn: &Connection, live: &[Drive]) -> Result<()> {
    if live.is_empty() {
        return Ok(());
    }
    let ts = now();
    for d in live {
        let Some(letter) = letter_of(&d.path) else { continue };
        conn.execute(
            "INSERT INTO drive_snapshots(letter, label, kind, total_bytes, free_bytes, last_seen)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(letter) DO UPDATE SET
                 label = excluded.label,
                 kind = excluded.kind,
                 total_bytes = excluded.total_bytes,
                 free_bytes = excluded.free_bytes,
                 last_seen = excluded.last_seen",
            params![
                letter,
                d.label,
                d.kind,
                d.total_bytes.unwrap_or(0) as i64,
                d.free_bytes.unwrap_or(0) as i64,
                ts,
            ],
        )?;
    }
    Ok(())
}

pub fn overview(conn: &Connection, connected: impl Fn(&str) -> bool) -> Result<Vec<DriveUsage>> {
    // video id -> (size, duration_s, is_watched, labelled, last_seen, drives it has copies on)
    struct VideoInfo {
        size: u64,
        duration_s: f64,
        watched: bool,
        labelled: bool,
        last_seen: String,
        letters: HashSet<String>,
    }
    let mut videos: BTreeMap<i64, VideoInfo> = BTreeMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT f.video_id, f.path, v.size, COALESCE(v.duration_s, 0.0), v.is_watched != 0,
                    EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id), v.last_seen
             FROM video_files f JOIN videos v ON v.id = f.video_id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, bool>(4)?,
                r.get::<_, bool>(5)?,
                r.get::<_, String>(6)?,
            ))
        })?;
        for row in rows {
            let (id, path, size, duration_s, watched, labelled, last_seen) = row?;
            if let Some(letter) = letter_of(&path) {
                let e = videos.entry(id).or_insert_with(|| VideoInfo {
                    size: size.max(0) as u64,
                    duration_s: duration_s.max(0.0),
                    watched,
                    labelled,
                    last_seen,
                    letters: HashSet::new(),
                });
                e.letters.insert(letter);
            }
        }
    }
    let mut drives: BTreeMap<String, DriveUsage> = BTreeMap::new();
    fn get<'a>(drives: &'a mut BTreeMap<String, DriveUsage>, letter: &str) -> &'a mut DriveUsage {
        drives
            .entry(letter.to_string())
            .or_insert_with(|| DriveUsage { letter: letter.to_string(), ..Default::default() })
    }
    for v in videos.values() {
        for letter in &v.letters {
            let d = get(&mut drives, letter);
            d.videos += 1;
            d.total_size += v.size;
            d.total_seconds += v.duration_s;
            if !v.watched {
                d.unwatched += 1;
                d.unwatched_seconds += v.duration_s;
            }
            if d.last_seen.as_deref().map_or(true, |cur| v.last_seen.as_str() > cur) {
                d.last_seen = Some(v.last_seen.clone());
            }
            if v.letters.len() == 1 {
                d.only_here += 1;
                if v.labelled {
                    d.labelled_only_here += 1;
                }
            }
        }
    }
    for (sql, is_fav) in [
        ("SELECT path FROM favorite_folders", true),
        ("SELECT folder_path FROM watchlist WHERE folder_path IS NOT NULL", false),
    ] {
        let mut stmt = conn.prepare(sql)?;
        let paths: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for p in paths {
            if let Some(letter) = letter_of(&p) {
                let d = get(&mut drives, &letter);
                if is_fav {
                    d.favorites += 1;
                } else {
                    d.watchlist += 1;
                }
            }
        }
    }
    // Watchlist videos count toward the drive their playable copy is on.
    let mut stmt = conn.prepare("SELECT v.last_known_path FROM watchlist w JOIN videos v ON v.id = w.video_id")?;
    let paths: Vec<Option<String>> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for p in paths.into_iter().flatten() {
        if let Some(letter) = letter_of(&p) {
            get(&mut drives, &letter).watchlist += 1;
        }
    }

    // Overlay persisted snapshots (volume label, capacity, free space, last-seen timestamp).
    {
        let mut stmt = conn.prepare("SELECT letter, label, kind, total_bytes, free_bytes, last_seen FROM drive_snapshots")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        for row in rows {
            let (letter, label, kind, total_bytes, free_bytes, last_seen) = row?;
            if let Some(d) = drives.get_mut(&letter) {
                d.label = Some(label);
                d.kind = Some(kind);
                if total_bytes > 0 {
                    d.total_bytes = Some(total_bytes as u64);
                    d.free_bytes = Some(free_bytes.max(0) as u64);
                }
                if d.last_seen.as_deref().map_or(true, |cur| last_seen.as_str() > cur) {
                    d.last_seen = Some(last_seen);
                }
            }
        }
    }

    let mut out: Vec<DriveUsage> = drives.into_values().collect();
    for d in &mut out {
        d.connected = connected(&d.letter);
    }
    Ok(out)
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryHealth {
    /// Cached thumbnail / preview / visual / face JPEGs whose video is no longer in the library.
    pub orphan_thumbs: usize,
    pub orphan_thumb_bytes: u64,
    /// Pathless unedited zombie video records.
    pub pathless_orphans: usize,
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HealthCleanup {
    pub files_removed: usize,
    pub bytes_freed: u64,
    pub orphans_removed: usize,
}

fn collect_orphan_thumbs(conn: &Connection, thumbs_dir: &Path) -> Result<Vec<(std::path::PathBuf, u64)>> {
    let known: HashSet<String> = {
        let mut stmt = conn.prepare("SELECT fingerprint FROM videos")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(thumbs_dir) else { return Ok(out) };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".jpg") else { continue };
        let fp = stem.split_once('-').map_or(stem, |(fp, _)| fp);
        if !fp.is_empty() && fp.chars().all(|c| c.is_ascii_hexdigit()) && !known.contains(fp) {
            let bytes = e.metadata().map(|m| m.len()).unwrap_or(0);
            out.push((e.path(), bytes));
        }
    }
    Ok(out)
}

pub fn check_health(conn: &Connection, thumbs_dir: &Path) -> Result<LibraryHealth> {
    let orphans = collect_orphan_thumbs(conn, thumbs_dir)?;
    let orphan_thumb_bytes = orphans.iter().map(|(_, b)| *b).sum();
    let pathless_orphans: usize = conn.query_row(
        "SELECT COUNT(*) FROM videos v
         WHERE v.last_known_path IS NULL
           AND NOT EXISTS (SELECT 1 FROM video_files f WHERE f.video_id = v.id)
           AND v.is_watched = 0
           AND NOT EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)
           AND NOT EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id)
           AND NOT EXISTS (SELECT 1 FROM watchlist w WHERE w.video_id = v.id)
           AND NOT EXISTS (SELECT 1 FROM subtitle_links s WHERE s.video_id = v.id)",
        [],
        |r| r.get::<_, i64>(0),
    )? as usize;
    Ok(LibraryHealth {
        orphan_thumbs: orphans.len(),
        orphan_thumb_bytes,
        pathless_orphans,
    })
}

pub fn clean_health(conn: &Connection, thumbs_dir: &Path) -> Result<HealthCleanup> {
    let orphans_removed = prune_pathless_orphans(conn, thumbs_dir)?;
    let orphan_thumbs = collect_orphan_thumbs(conn, thumbs_dir)?;
    let mut files_removed = 0;
    let mut bytes_freed = 0;
    for (path, bytes) in orphan_thumbs {
        if std::fs::remove_file(&path).is_ok() {
            files_removed += 1;
            bytes_freed += bytes;
        }
    }
    Ok(HealthCleanup { files_removed, bytes_freed, orphans_removed })
}

const SAMPLE: usize = 50;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepointCheck {
    pub sampled: usize,
    pub found: usize,
}

/// Before moving `from` to `to`: how many of a sample of `from`'s files exist under `to`.
pub fn repoint_check(conn: &Connection, from: &str, to: &str, exists: impl Fn(&Path) -> bool) -> Result<RepointCheck> {
    let mut stmt = conn.prepare("SELECT path FROM video_files WHERE upper(substr(path, 1, 2)) = ?1 ORDER BY random() LIMIT ?2")?;
    let paths: Vec<String> = stmt.query_map(params![from, SAMPLE as i64], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let found = paths.iter().filter(|p| exists(Path::new(&format!("{to}{}", &p[2..])))).count();
    Ok(RepointCheck { sampled: paths.len(), found })
}

/// Rewrite every library path on `from` to the same path on `to`. Entries that already exist
/// under `to` (e.g. that drive was browsed since) win, and the old duplicates are dropped.
/// Returns how many file entries moved.
pub fn repoint(conn: &mut Connection, from: &str, to: &str) -> Result<usize> {
    let tx = conn.transaction()?;
    let on_from = |col: &str| format!("upper(substr({col}, 1, 2)) = ?1");
    let moved = tx.execute(
        &format!("UPDATE OR IGNORE video_files SET path = ?2 || substr(path, 3) WHERE {}", on_from("path")),
        params![from, to],
    )?;
    tx.execute(&format!("DELETE FROM video_files WHERE {}", on_from("path")), [from])?;
    tx.execute(
        &format!("UPDATE videos SET last_known_path = ?2 || substr(last_known_path, 3) WHERE {}", on_from("last_known_path")),
        params![from, to],
    )?;
    for (table, col) in [("favorite_folders", "path"), ("watchlist", "folder_path"), ("subtitle_links", "path")] {
        tx.execute(&format!("UPDATE OR IGNORE {table} SET {col} = ?2 || substr({col}, 3) WHERE {}", on_from(col)), params![from, to])?;
        tx.execute(&format!("DELETE FROM {table} WHERE {}", on_from(col)), [from])?;
    }
    tx.execute("DELETE FROM drive_snapshots WHERE letter = ?1", [from])?;
    tx.commit()?;
    Ok(moved)
}

/// Forget a retired drive: its file entries (videos with no copy elsewhere go entirely, with
/// their labels and history), plus favorites and watchlist folders on it. Returns how many
/// video records were removed.
pub fn forget_drive(conn: &Connection, thumbs_dir: &Path, letter: &str) -> Result<usize> {
    let paths: Vec<String> = {
        let mut stmt = conn.prepare("SELECT path FROM video_files WHERE upper(substr(path, 1, 2)) = ?1")?;
        let rows = stmt.query_map([letter], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut removed = 0;
    for p in paths {
        if forget_path(conn, thumbs_dir, &p)? {
            removed += 1;
        }
    }
    for (table, col) in [("favorite_folders", "path"), ("watchlist", "folder_path"), ("subtitle_links", "path")] {
        conn.execute(&format!("DELETE FROM {table} WHERE upper(substr({col}, 1, 2)) = ?1"), [letter])?;
    }
    conn.execute("DELETE FROM drive_snapshots WHERE letter = ?1", [letter])?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    /// E: holds a labelled video only there and a copy of one also on D:; plus a favorite and
    /// a watchlist folder on E:.
    fn library() -> Connection {
        let conn = crate::db::open_in_memory().unwrap();
        let only_e = upsert_video(&conn, "f1", 100, None, "E:\\Shows\\a.mkv", "a.mkv").unwrap();
        upsert_video(&conn, "f2", 50, None, "E:\\Movies\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f2", 50, None, "D:\\Backup\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f3", 10, None, "D:\\c.mkv", "c.mkv").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00'); INSERT INTO video_tags VALUES ({only_e},1);
             INSERT INTO favorite_folders(path,label) VALUES ('E:\\Shows','Shows');
             INSERT INTO watchlist(folder_path,position,added_at) VALUES ('E:\\Movies',0,'t');
             INSERT INTO watch_history(video_id, started_at) VALUES ({only_e},'t');"
        ))
        .unwrap();
        conn
    }

    #[test]
    fn letters() {
        assert_eq!(letter_of("e:\\x"), Some("E:".into()));
        assert_eq!(letter_of("\\\\server\\share"), None);
        assert_eq!(parse_letter("f:\\").unwrap(), "F:");
        assert!(parse_letter("F:\\Movies").is_err());
    }

    #[test]
    fn overview_counts_per_drive() {
        let conn = library();
        let o = overview(&conn, |l| l == "D:").unwrap();
        let e = o.iter().find(|d| d.letter == "E:").unwrap();
        assert_eq!(
            (e.videos, e.only_here, e.labelled_only_here, e.total_size, e.favorites, e.watchlist, e.connected),
            (2, 1, 1, 150, 1, 1, false)
        );
        let d = o.iter().find(|d| d.letter == "D:").unwrap();
        assert_eq!((d.videos, d.only_here, d.connected), (2, 1, true));
    }

    #[test]
    fn repoint_moves_everything_and_merges_with_existing_entries() {
        let mut conn = library();
        // F: was already browsed: one of E:'s files is known there too.
        upsert_video(&conn, "f1", 100, None, "F:\\Shows\\a.mkv", "a.mkv").unwrap();

        let check = repoint_check(&conn, "E:", "F:", |p| p.to_string_lossy().contains("Shows")).unwrap();
        assert_eq!(check, RepointCheck { sampled: 2, found: 1 });

        repoint(&mut conn, "E:", "F:").unwrap();
        let list = |sql: &str| -> Vec<String> {
            let mut st = conn.prepare(sql).unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(list("SELECT path FROM video_files WHERE path LIKE 'E:%'"), Vec::<String>::new());
        assert_eq!(list("SELECT path FROM video_files WHERE path LIKE 'F:%' ORDER BY path"), vec!["F:\\Movies\\b.mkv", "F:\\Shows\\a.mkv"]);
        assert_eq!(list("SELECT last_known_path FROM videos WHERE filename = 'a.mkv'"), vec!["F:\\Shows\\a.mkv"]);
        assert_eq!(list("SELECT path FROM favorite_folders"), vec!["F:\\Shows"]);
        assert_eq!(list("SELECT folder_path FROM watchlist"), vec!["F:\\Movies"]);
        let tags: i64 = conn.query_row("SELECT COUNT(*) FROM video_tags", [], |r| r.get(0)).unwrap();
        assert_eq!(tags, 1, "labels untouched");
    }

    #[test]
    fn forgetting_a_drive_keeps_videos_with_copies_elsewhere() {
        let conn = library();
        let thumbs = tempfile::tempdir().unwrap();
        assert_eq!(forget_drive(&conn, thumbs.path(), "E:").unwrap(), 1);
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM videos"), 2, "b.mkv survives via its D: copy");
        assert_eq!(count("SELECT COUNT(*) FROM video_files WHERE path LIKE 'E:%'"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM favorite_folders"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM watchlist"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM watch_history"), 0, "only-E: video's history went with it");
        assert_eq!(count("SELECT COUNT(*) FROM tags"), 1, "the label itself stays");
    }

    #[test]
    fn snapshots_persist_for_offline_drives_and_count_unwatched() {
        let conn = library();
        conn.execute("UPDATE videos SET duration_s = 120.0, is_watched = 1 WHERE fingerprint = 'f1'", []).unwrap();
        conn.execute("UPDATE videos SET duration_s = 300.0, is_watched = 0 WHERE fingerprint = 'f2'", []).unwrap();
        record_snapshots(
            &conn,
            &[Drive {
                path: "E:\\".into(),
                label: "Archive 4TB".into(),
                kind: "removable".into(),
                total_bytes: Some(4_000_000_000_000),
                free_bytes: Some(1_200_000_000_000),
            }],
        )
        .unwrap();
        // E: is now disconnected — snapshot metadata should still surface.
        let o = overview(&conn, |l| l == "D:").unwrap();
        let e = o.iter().find(|d| d.letter == "E:").unwrap();
        assert!(!e.connected);
        assert_eq!(e.label.as_deref(), Some("Archive 4TB"));
        assert_eq!(e.kind.as_deref(), Some("removable"));
        assert_eq!(e.total_bytes, Some(4_000_000_000_000));
        assert_eq!(e.free_bytes, Some(1_200_000_000_000));
        assert!(e.last_seen.is_some());
        assert_eq!(e.unwatched, 1);
        assert_eq!(e.total_seconds, 420.0);
        assert_eq!(e.unwatched_seconds, 300.0);
    }

    #[test]
    fn health_detects_and_cleans_orphan_thumbnails() {
        let conn = library();
        let thumbs = tempfile::tempdir().unwrap();
        // Live thumbnail + live preview frame for f1 (kept)
        std::fs::write(thumbs.path().join("f1.jpg"), vec![0u8; 100]).unwrap();
        std::fs::write(thumbs.path().join("f1-0.jpg"), vec![0u8; 50]).unwrap();
        // Orphaned thumbnail + orphaned preview frame for deleted fingerprint f99 (removed)
        std::fs::write(thumbs.path().join("f99.jpg"), vec![0u8; 200]).unwrap();
        std::fs::write(thumbs.path().join("f99-1.jpg"), vec![0u8; 80]).unwrap();
        // Face crop is untouched (face_ prefix, non-hex)
        std::fs::write(thumbs.path().join("face_42.jpg"), vec![0u8; 60]).unwrap();

        let h = check_health(&conn, thumbs.path()).unwrap();
        assert_eq!(h.orphan_thumbs, 2);
        assert_eq!(h.orphan_thumb_bytes, 280);
        assert_eq!(h.pathless_orphans, 0);

        let cleaned = clean_health(&conn, thumbs.path()).unwrap();
        assert_eq!(cleaned.files_removed, 2);
        assert_eq!(cleaned.bytes_freed, 280);
        assert!(thumbs.path().join("f1.jpg").exists());
        assert!(thumbs.path().join("f1-0.jpg").exists());
        assert!(thumbs.path().join("face_42.jpg").exists());
        assert!(!thumbs.path().join("f99.jpg").exists());
        assert!(!thumbs.path().join("f99-1.jpg").exists());
    }
}
