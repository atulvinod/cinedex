use crate::error::Result;
use crate::fingerprint::fingerprint;
use crate::state::Shared;
use chrono::Utc;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, ToSql};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: i64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryVideo {
    pub id: i64,
    pub fingerprint: String,
    pub filename: String,
    pub path: Option<String>,
    pub online: bool,
    pub size: i64,
    pub mtime: Option<i64>,
    /// File creation time (Unix seconds), read from disk while the file is reachable.
    pub created: Option<i64>,
    pub duration_s: Option<f64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub codec: Option<String>,
    pub is_watched: bool,
    pub last_position_s: Option<f64>,
    pub last_watched_at: Option<String>,
    pub tags: Vec<Tag>,
    pub thumb: Option<String>,
}

pub fn now() -> String {
    Utc::now().to_rfc3339()
}

pub fn file_mtime(meta: &std::fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

/// Creation time in Unix seconds (when the file arrived on this disk, on Windows).
pub fn file_created(meta: &std::fs::Metadata) -> Option<i64> {
    meta.created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

pub fn thumb_path(thumbs_dir: &Path, fingerprint: &str) -> PathBuf {
    thumbs_dir.join(format!("{fingerprint}.jpg"))
}

/// Preview frames per video, spread evenly through it (for hover previews and the detail panel).
pub const FRAME_COUNT: usize = 5;

/// File name of preview frame `i`, beside the thumbnail: `<fingerprint>-<i>.jpg`.
pub fn frame_name(fingerprint: &str, i: usize) -> String {
    format!("{fingerprint}-{i}.jpg")
}

/// Whether another process currently holds a write or delete handle to `path` (e.g. a copy,
/// download, or remux in progress). Concurrent readers (such as media players) still succeed.
#[cfg(windows)]
pub fn is_open_for_write(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 1;
    const ERROR_SHARING_VIOLATION: i32 = 32;
    match std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(path) {
        Ok(_) => false,
        Err(e) => e.raw_os_error() == Some(ERROR_SHARING_VIOLATION),
    }
}

#[cfg(not(windows))]
pub fn is_open_for_write(_path: &Path) -> bool {
    false
}

/// Normalise frontend-supplied paths so they compare equal to `read_dir` output.
pub fn normalize_path(p: &str) -> String {
    let mut s = p.replace('/', "\\");
    if s.len() == 2 && s.ends_with(':') {
        s.push('\\');
    }
    if s.get(1..2) == Some(":") {
        s = s[0..1].to_ascii_uppercase() + &s[1..];
    }
    s
}

/// Returns the video id if `path` is already known with the same size and mtime,
/// letting us skip re-hashing on every folder visit.
pub fn cached_id(conn: &Connection, path: &str, size: i64, mtime: Option<i64>) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT video_id FROM video_files WHERE path = ?1 AND size = ?2 AND mtime IS ?3",
            params![path, size, mtime],
            |r| r.get(0),
        )
        .optional()?)
}

/// Delete a video row if it has no remaining paths and no user data (not watched, no history,
/// no labels, not on watchlist, no subtitle link). Returns its fingerprint when deleted.
fn prune_if_unreferenced_orphan(conn: &Connection, id: i64) -> Result<Option<String>> {
    let orphan: Option<String> = conn
        .query_row(
            "SELECT v.fingerprint FROM videos v
             WHERE v.id = ?1
               AND v.last_known_path IS NULL
               AND NOT EXISTS (SELECT 1 FROM video_files f WHERE f.video_id = v.id)
               AND v.is_watched = 0
               AND NOT EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM watchlist w WHERE w.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM subtitle_links s WHERE s.video_id = v.id)",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(fp) = orphan {
        conn.execute("DELETE FROM videos WHERE id = ?1", [id])?;
        Ok(Some(fp))
    } else {
        Ok(None)
    }
}

/// Remove stale pathless video records left behind by interrupted copies/downloads:
/// rows with `last_known_path IS NULL`, no `video_files` entries, and no user data.
pub fn prune_pathless_orphans(conn: &Connection, thumbs_dir: &Path) -> Result<usize> {
    let orphans: Vec<(i64, String)> = {
        let mut stmt = conn.prepare(
            "SELECT v.id, v.fingerprint FROM videos v
             WHERE v.last_known_path IS NULL
               AND NOT EXISTS (SELECT 1 FROM video_files f WHERE f.video_id = v.id)
               AND v.is_watched = 0
               AND NOT EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM watchlist w WHERE w.video_id = v.id)
               AND NOT EXISTS (SELECT 1 FROM subtitle_links s WHERE s.video_id = v.id)",
        )?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    for (id, fp) in &orphans {
        conn.execute("DELETE FROM videos WHERE id = ?1", [id])?;
        remove_thumb_files(thumbs_dir, fp);
    }
    Ok(orphans.len())
}

/// Insert or update a video by fingerprint and record where it currently lives.
/// Identical copies at different paths map to the same video.
#[cfg(test)]
pub fn upsert_video(
    conn: &Connection,
    fp: &str,
    size: i64,
    mtime: Option<i64>,
    path: &str,
    filename: &str,
) -> Result<i64> {
    Ok(upsert_video_inner(conn, fp, size, mtime, path, filename)?.0)
}

fn upsert_video_inner(
    conn: &Connection,
    fp: &str,
    size: i64,
    mtime: Option<i64>,
    path: &str,
    filename: &str,
) -> Result<(i64, Vec<String>)> {
    let ts = now();
    // Remember any records that previously owned this path with a different fingerprint so we can
    // drop unreferenced, unedited orphans (e.g. a file indexed mid-download before finishing).
    let replaced_ids: Vec<i64> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM videos WHERE last_known_path = ?1 AND fingerprint != ?2
             UNION
             SELECT f.video_id FROM video_files f
             JOIN videos v ON v.id = f.video_id
             WHERE f.path = ?1 AND v.fingerprint != ?2",
        )?;
        let rows = stmt.query_map(params![path, fp], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    // Any other record that claimed this path is stale (the file was replaced).
    conn.execute(
        "UPDATE videos SET last_known_path = NULL WHERE last_known_path = ?1 AND fingerprint != ?2",
        params![path, fp],
    )?;
    let id = conn.query_row(
        "INSERT INTO videos(fingerprint, size, mtime, last_known_path, filename, first_seen, last_seen)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(fingerprint) DO UPDATE SET
             mtime = excluded.mtime,
             last_known_path = excluded.last_known_path,
             filename = excluded.filename,
             last_seen = excluded.last_seen
         RETURNING id",
        params![fp, size, mtime, path, filename, ts],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO video_files(path, video_id, size, mtime) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(path) DO UPDATE SET video_id = excluded.video_id, size = excluded.size, mtime = excluded.mtime",
        params![path, id, size, mtime],
    )?;
    let mut pruned_fps = Vec::new();
    for old_id in replaced_ids {
        if let Some(old_fp) = prune_if_unreferenced_orphan(conn, old_id)? {
            pruned_fps.push(old_fp);
        }
    }
    Ok((id, pruned_fps))
}

fn remove_thumb_files(thumbs_dir: &Path, fp: &str) {
    let _ = std::fs::remove_file(thumb_path(thumbs_dir, fp));
    for i in 0..FRAME_COUNT {
        let _ = std::fs::remove_file(thumbs_dir.join(frame_name(fp, i)));
    }
    for i in 0..crate::visual::FRAMES_PER_VIDEO {
        let _ = std::fs::remove_file(thumbs_dir.join(crate::visual::frame_name(fp, i)));
    }
}

/// Remove a video record directly by id (along with its file entries, labels, history, watchlist
/// entry and cached thumbnails). Touches nothing on disk. Useful for offline or pathless records.
pub fn forget_video(conn: &Connection, thumbs_dir: &Path, id: i64) -> Result<bool> {
    let fp: Option<String> = conn
        .query_row("SELECT fingerprint FROM videos WHERE id = ?", [id], |r| r.get(0))
        .optional()?;
    let deleted = conn.execute("DELETE FROM videos WHERE id = ?", [id])?;
    if deleted > 0 {
        if let Some(fp) = fp {
            remove_thumb_files(thumbs_dir, &fp);
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Forget a file that was deleted. When no other copy of the video is known, the video's
/// record goes too (with its tags, history and thumbnail); otherwise it points at a copy.
/// Returns true if the video record was removed.
pub fn forget_path(conn: &Connection, thumbs_dir: &Path, path: &str) -> Result<bool> {
    let video_id: Option<i64> = conn
        .query_row("SELECT video_id FROM video_files WHERE path = ?", [path], |r| r.get(0))
        .optional()?;
    conn.execute("DELETE FROM video_files WHERE path = ?", [path])?;
    let Some(id) = video_id else { return Ok(false) };
    let other: Option<String> = conn
        .query_row("SELECT path FROM video_files WHERE video_id = ? LIMIT 1", [id], |r| r.get(0))
        .optional()?;
    match other {
        Some(other) => {
            conn.execute(
                "UPDATE videos SET last_known_path = ?1 WHERE id = ?2 AND last_known_path = ?3",
                params![other, id, path],
            )?;
            Ok(false)
        }
        None => forget_video(conn, thumbs_dir, id),
    }
}

/// Forget a deleted folder: every video file under it (via [`forget_path`]), plus favorites and
/// watchlist folder entries for it or anything inside it. Returns how many video records went.
pub fn forget_folder(conn: &Connection, thumbs_dir: &Path, folder: &str) -> Result<usize> {
    let folder = folder.trim_end_matches('\\');
    // Paths can contain LIKE wildcards; escape them so only the folder's own subtree matches.
    // e.g. `D:\Shows` -> `D:\\Shows\\%`: the escaped folder, an escaped separator, then any rest.
    let pattern = format!("{}\\\\%", folder.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let files: Vec<String> = {
        let mut stmt = conn.prepare("SELECT path FROM video_files WHERE path LIKE ?1 ESCAPE '\\'")?;
        let rows = stmt.query_map([&pattern], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut removed = 0;
    for f in files {
        if forget_path(conn, thumbs_dir, &f)? {
            removed += 1;
        }
    }
    for table_col in [("favorite_folders", "path"), ("watchlist", "folder_path")] {
        let (table, col) = table_col;
        conn.execute(
            &format!("DELETE FROM {table} WHERE {col} = ?1 COLLATE NOCASE OR {col} LIKE ?2 ESCAPE '\\'"),
            params![folder, pattern],
        )?;
    }
    Ok(removed)
}

/// Make sure the file at `path` has a library record, hashing it if needed.
pub fn ensure_indexed(shared: &Shared, path: &Path) -> Result<i64> {
    let meta = std::fs::metadata(path)?;
    let size = meta.len() as i64;
    let mtime = file_mtime(&meta);
    let path_str = normalize_path(&path.to_string_lossy());
    if let Some(id) = cached_id(&shared.db(), &path_str, size, mtime)? {
        return Ok(id);
    }
    let (fp, _) = fingerprint(path)?;
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let (id, pruned_fps) = upsert_video_inner(&shared.db(), &fp, size, mtime, &path_str, &filename)?;
    for old_fp in pruned_fps {
        remove_thumb_files(&shared.thumbs_dir, &old_fp);
    }
    Ok(id)
}

const VIDEO_SELECT: &str = "
    SELECT v.id, v.fingerprint, v.filename, v.last_known_path, v.size, v.mtime, v.duration_s,
           v.width, v.height, v.codec, v.is_watched,
           (SELECT h.position_s FROM watch_history h WHERE h.video_id = v.id
              ORDER BY h.started_at DESC, h.id DESC LIMIT 1),
           (SELECT MAX(COALESCE(h.ended_at, h.started_at)) FROM watch_history h WHERE h.video_id = v.id)
    FROM videos v";

/// Load videos matching `where_sql` (which may reference `v.`) along with their tags.
pub fn load_videos(
    conn: &Connection,
    thumbs_dir: &Path,
    where_sql: &str,
    params: &[&dyn ToSql],
    order_sql: &str,
) -> Result<Vec<LibraryVideo>> {
    let sql = format!("{VIDEO_SELECT} WHERE {where_sql} {order_sql}");
    let mut stmt = conn.prepare(&sql)?;
    let mut videos: Vec<LibraryVideo> = stmt
        .query_map(params_from_iter(params.iter()), |r| {
            let path: Option<String> = r.get(3)?;
            let fp: String = r.get(1)?;
            // One stat answers both "is it reachable?" and "when was it created?".
            let meta = path.as_deref().and_then(|p| std::fs::metadata(p).ok());
            Ok(LibraryVideo {
                id: r.get(0)?,
                online: meta.is_some(),
                created: meta.as_ref().and_then(file_created),
                thumb: Some(thumb_path(thumbs_dir, &fp))
                    .filter(|p| p.exists())
                    .map(|p| p.to_string_lossy().to_string()),
                fingerprint: fp,
                filename: r.get(2)?,
                path,
                size: r.get(4)?,
                mtime: r.get(5)?,
                duration_s: r.get(6)?,
                width: r.get(7)?,
                height: r.get(8)?,
                codec: r.get(9)?,
                is_watched: r.get::<_, i64>(10)? != 0,
                last_position_s: r.get(11)?,
                last_watched_at: r.get(12)?,
                tags: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;

    if !videos.is_empty() {
        // Ids are integers we just read, so inlining them is safe.
        let ids: Vec<String> = videos.iter().map(|v| v.id.to_string()).collect();
        let sql = format!(
            "SELECT vt.video_id, t.id, t.name, t.color FROM video_tags vt
             JOIN tags t ON t.id = vt.tag_id
             WHERE vt.video_id IN ({}) ORDER BY t.name COLLATE NOCASE",
            ids.join(",")
        );
        let mut by_video: HashMap<i64, Vec<Tag>> = HashMap::new();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, Tag { id: r.get(1)?, name: r.get(2)?, color: r.get(3)? }))
        })?;
        for row in rows {
            let (vid, tag) = row?;
            by_video.entry(vid).or_default().push(tag);
        }
        for v in &mut videos {
            v.tags = by_video.remove(&v.id).unwrap_or_default();
        }
    }
    Ok(videos)
}

pub fn load_video(conn: &Connection, thumbs_dir: &Path, id: i64) -> Result<Option<LibraryVideo>> {
    Ok(load_videos(conn, thumbs_dir, "v.id = ?", &[&id], "")?.into_iter().next())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_follows_renames_and_clears_stale_paths() {
        let conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fp1", 10, Some(1), "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fp1", 10, Some(1), "D:\\moved\\b.mkv", "b.mkv").unwrap();
        assert_eq!(a, b);
        // A different file now sits at fp1's path.
        let c = upsert_video(&conn, "fp2", 10, Some(1), "D:\\moved\\b.mkv", "b.mkv").unwrap();
        assert_ne!(c, a);
        let p: Option<String> = conn
            .query_row("SELECT last_known_path FROM videos WHERE id = ?", [a], |r| r.get(0))
            .unwrap();
        assert_eq!(p, None);
    }

    #[test]
    fn duplicate_copies_share_a_record_and_both_stay_cached() {
        let conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fp", 10, Some(1), "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fp", 10, Some(1), "E:\\copy.mkv", "copy.mkv").unwrap();
        assert_eq!(a, b);
        assert_eq!(cached_id(&conn, "D:\\a.mkv", 10, Some(1)).unwrap(), Some(a));
        assert_eq!(cached_id(&conn, "E:\\copy.mkv", 10, Some(1)).unwrap(), Some(a));
        assert_eq!(cached_id(&conn, "E:\\copy.mkv", 11, Some(1)).unwrap(), None);
    }

    #[test]
    fn forgetting_paths_keeps_records_until_the_last_copy_is_gone() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let id = upsert_video(&conn, "fp", 10, Some(1), "D:\\a.mkv", "a.mkv").unwrap();
        upsert_video(&conn, "fp", 10, Some(1), "E:\\copy.mkv", "copy.mkv").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'x','#fff'); INSERT INTO video_tags VALUES ({id},1);
             INSERT INTO watch_history(video_id, started_at) VALUES ({id}, 't');"
        ))
        .unwrap();
        std::fs::write(thumb_path(thumbs.path(), "fp"), b"jpg").unwrap();

        assert!(!forget_path(&conn, thumbs.path(), "E:\\copy.mkv").unwrap(), "a copy remains");
        assert!(forget_path(&conn, thumbs.path(), "D:\\a.mkv").unwrap(), "last copy deleted");
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM videos"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM video_tags"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM watch_history"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM tags"), 1, "the tag itself stays");
        assert!(!thumb_path(thumbs.path(), "fp").exists());
        assert!(!forget_path(&conn, thumbs.path(), "Z:\\unknown.mkv").unwrap());
    }

    #[test]
    fn last_known_path_moves_to_a_remaining_copy() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let id = upsert_video(&conn, "fp", 10, Some(1), "E:\\copy.mkv", "copy.mkv").unwrap();
        upsert_video(&conn, "fp", 10, Some(1), "D:\\a.mkv", "a.mkv").unwrap();
        forget_path(&conn, thumbs.path(), "D:\\a.mkv").unwrap();
        let p: String = conn.query_row("SELECT last_known_path FROM videos WHERE id = ?", [id], |r| r.get(0)).unwrap();
        assert_eq!(p, "E:\\copy.mkv");
    }

    #[test]
    fn forgetting_a_folder_drops_its_subtree_only() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        upsert_video(&conn, "f1", 1, None, "D:\\Shows\\a.mkv", "a.mkv").unwrap();
        upsert_video(&conn, "f2", 1, None, "D:\\Shows\\S1\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f3", 1, None, "D:\\Shows2\\c.mkv", "c.mkv").unwrap(); // sibling with a shared prefix
        upsert_video(&conn, "f4", 1, None, "D:\\100%_real\\d.mkv", "d.mkv").unwrap();
        conn.execute_batch(
            "INSERT INTO favorite_folders(path,label) VALUES ('D:\\Shows','Shows'),('D:\\Shows\\S1','S1'),('D:\\Shows2','Shows2');
             INSERT INTO watchlist(folder_path,position,added_at) VALUES ('D:\\Shows\\S1',0,'t'),('D:\\Shows2',1,'t');",
        )
        .unwrap();

        assert_eq!(forget_folder(&conn, thumbs.path(), "D:\\Shows").unwrap(), 2);
        let names = |sql: &str| -> Vec<String> {
            let mut st = conn.prepare(sql).unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(names("SELECT filename FROM videos ORDER BY filename"), vec!["c.mkv", "d.mkv"]);
        assert_eq!(names("SELECT path FROM favorite_folders"), vec!["D:\\Shows2"]);
        assert_eq!(names("SELECT folder_path FROM watchlist"), vec!["D:\\Shows2"]);

        // Wildcard characters in the folder name are matched literally.
        assert_eq!(forget_folder(&conn, thumbs.path(), "D:\\100%_real").unwrap(), 1);
        assert_eq!(forget_folder(&conn, thumbs.path(), "D:\\1").unwrap(), 0);
    }

    #[test]
    fn forgetting_a_video_by_id_drops_pathless_and_offline_records() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let id = upsert_video(&conn, "fp_orphan", 10, Some(1), "E:\\gone.mkv", "gone.mkv").unwrap();
        // Simulate a pathless record (no video_files and NULL last_known_path).
        conn.execute("DELETE FROM video_files WHERE video_id = ?", [id]).unwrap();
        conn.execute("UPDATE videos SET last_known_path = NULL WHERE id = ?", [id]).unwrap();
        std::fs::write(thumb_path(thumbs.path(), "fp_orphan"), b"jpg").unwrap();

        assert!(forget_video(&conn, thumbs.path(), id).unwrap());
        assert!(!forget_video(&conn, thumbs.path(), id).unwrap());
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM videos", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
        assert!(!thumb_path(thumbs.path(), "fp_orphan").exists());
    }

    #[test]
    fn normalizes_paths() {
        assert_eq!(normalize_path("d:"), "D:\\");
        assert_eq!(normalize_path("d:/Movies/x"), "D:\\Movies\\x");
    }

    #[test]
    fn upsert_prunes_superseded_unedited_orphans_but_keeps_user_data() {
        let conn = crate::db::open_in_memory().unwrap();
        // Same path hashed three times while downloading/changing: earlier unedited rows are dropped.
        let a = upsert_video(&conn, "fp1", 10, Some(1), "F:\\dl.mp4", "dl.mp4").unwrap();
        let b = upsert_video(&conn, "fp2", 20, Some(2), "F:\\dl.mp4", "dl.mp4").unwrap();
        let c = upsert_video(&conn, "fp3", 30, Some(3), "F:\\dl.mp4", "dl.mp4").unwrap();
        assert_ne!(a, b);
        assert_ne!(b, c);
        let ids: Vec<i64> = {
            let mut st = conn.prepare("SELECT id FROM videos ORDER BY id").unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(ids, vec![c], "superseded partial records should not linger as pathless zombies");

        // Once a record has user data (e.g. a label), replacing the file at that path preserves it.
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Keep','#fff'); INSERT INTO video_tags VALUES ({c},1);"
        ))
        .unwrap();
        let d = upsert_video(&conn, "fp4", 40, Some(4), "F:\\dl.mp4", "dl.mp4").unwrap();
        let kept: Option<Option<String>> = conn
            .query_row("SELECT last_known_path FROM videos WHERE id = ?", [c], |r| r.get(0))
            .optional()
            .unwrap();
        assert_eq!(kept, Some(None), "labelled record is preserved even when path is reassigned");
        assert_ne!(d, c);
    }

    #[test]
    fn prune_pathless_orphans_drops_unedited_ghosts_only() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let ghost = upsert_video(&conn, "fp_ghost", 10, Some(1), "F:\\g.mp4", "g.mp4").unwrap();
        let labelled = upsert_video(&conn, "fp_keep", 10, Some(1), "F:\\k.mp4", "k.mp4").unwrap();
        let offline = upsert_video(&conn, "fp_off", 10, Some(1), "E:\\away.mp4", "away.mp4").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Tag','#fff'); INSERT INTO video_tags VALUES ({labelled},1);
             DELETE FROM video_files WHERE video_id IN ({ghost}, {labelled});
             UPDATE videos SET last_known_path = NULL WHERE id IN ({ghost}, {labelled});"
        ))
        .unwrap();
        std::fs::write(thumb_path(thumbs.path(), "fp_ghost"), b"jpg").unwrap();
        std::fs::write(thumb_path(thumbs.path(), "fp_keep"), b"jpg").unwrap();

        let removed = prune_pathless_orphans(&conn, thumbs.path()).unwrap();
        assert_eq!(removed, 1);
        assert!(!thumb_path(thumbs.path(), "fp_ghost").exists());
        assert!(thumb_path(thumbs.path(), "fp_keep").exists());
        let remaining: Vec<i64> = {
            let mut st = conn.prepare("SELECT id FROM videos ORDER BY id").unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(remaining, vec![labelled, offline]);
    }

    #[cfg(windows)]
    #[test]
    fn detects_files_open_for_write_without_blocking_readers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("downloading.mp4");
        {
            let _writer = std::fs::OpenOptions::new().write(true).create(true).open(&path).unwrap();
            assert!(is_open_for_write(&path), "active write handle should be detected");
        }
        assert!(!is_open_for_write(&path), "closed file should not be reported as open for write");
        {
            let _reader = std::fs::File::open(&path).unwrap();
            assert!(!is_open_for_write(&path), "read-only handle (e.g. media player) should be allowed");
        }
    }
}
