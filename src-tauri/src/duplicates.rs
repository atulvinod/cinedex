//! Identical copies of the same video (same content fingerprint) at different paths.
use crate::error::Result;
use crate::library::{file_created, file_mtime, forget_path, load_videos, LibraryVideo};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    pub path: String,
    /// The file is there right now.
    pub exists: bool,
    /// Its drive isn't connected, so we can't tell whether the copy still exists.
    pub drive_offline: bool,
    pub created: Option<i64>,
    pub mtime: Option<i64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub video: LibraryVideo,
    pub copies: Vec<Copy>,
    /// Bytes freed by keeping one of the copies that exist.
    pub reclaimable: u64,
}

fn drive_online(path: &str) -> bool {
    Path::new(path).components().next().is_some_and(|root| {
        let root = format!("{}\\", root.as_os_str().to_string_lossy());
        Path::new(&root).exists()
    })
}

/// Videos with two or more copies on disk, biggest savings first. Paths whose drive is
/// connected but whose file is gone are forgotten on the way (only while another copy of
/// that video still exists, so a video's labels and history are never dropped here).
pub fn find(conn: &Connection, thumbs_dir: &Path) -> Result<Vec<DuplicateGroup>> {
    let rows: Vec<(i64, String)> = {
        let mut stmt = conn.prepare(
            "SELECT video_id, path FROM video_files
             WHERE video_id IN (SELECT video_id FROM video_files GROUP BY video_id HAVING COUNT(*) > 1)
             ORDER BY video_id, path",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut by_video: HashMap<i64, Vec<Copy>> = HashMap::new();
    for (id, path) in rows {
        let meta = std::fs::metadata(&path).ok();
        by_video.entry(id).or_default().push(Copy {
            exists: meta.is_some(),
            drive_offline: meta.is_none() && !drive_online(&path),
            created: meta.as_ref().and_then(file_created),
            mtime: meta.as_ref().and_then(file_mtime),
            path,
        });
    }

    let mut groups = Vec::new();
    for (id, mut copies) in by_video {
        let present = copies.iter().filter(|c| c.exists).count();
        if present > 0 {
            for stale in copies.iter().filter(|c| !c.exists && !c.drive_offline) {
                forget_path(conn, thumbs_dir, &stale.path)?;
            }
            copies.retain(|c| c.exists || c.drive_offline);
        }
        if present < 2 {
            continue;
        }
        let Some(video) = load_videos(conn, thumbs_dir, "v.id = ?", &[&id], "")?.into_iter().next() else { continue };
        let reclaimable = video.size.max(0) as u64 * (present as u64 - 1);
        groups.push(DuplicateGroup { video, copies, reclaimable });
    }
    groups.sort_by(|a, b| b.reclaimable.cmp(&a.reclaimable).then_with(|| a.video.filename.cmp(&b.video.filename)));
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    #[test]
    fn finds_copies_on_disk_and_prunes_missing_ones() {
        let dir = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let conn = crate::db::open_in_memory().unwrap();
        let path = |n: &str| dir.path().join(n).to_string_lossy().to_string();
        let write = |n: &str, len: usize| std::fs::write(dir.path().join(n), vec![0u8; len]).unwrap();

        // Big movie: three copies on disk, plus one path whose file was deleted.
        for n in ["big1.mkv", "big2.mkv", "big3.mkv"] {
            write(n, 1000);
        }
        for n in ["big1.mkv", "big2.mkv", "big3.mkv", "big-gone.mkv"] {
            upsert_video(&conn, "fpBig", 1000, None, &path(n), n).unwrap();
        }
        // Small clip: two copies.
        write("small1.mp4", 10);
        write("small2.mp4", 10);
        upsert_video(&conn, "fpSmall", 10, None, &path("small1.mp4"), "small1.mp4").unwrap();
        upsert_video(&conn, "fpSmall", 10, None, &path("small2.mp4"), "small2.mp4").unwrap();
        // Moved outside the app: one copy left on disk, so not a duplicate.
        write("moved.avi", 50);
        upsert_video(&conn, "fpMoved", 50, None, &path("old-place.avi"), "old-place.avi").unwrap();
        upsert_video(&conn, "fpMoved", 50, None, &path("moved.avi"), "moved.avi").unwrap();
        // Everything gone: the record (and its labels) must survive.
        let lost = upsert_video(&conn, "fpLost", 5, None, &path("x.mkv"), "x.mkv").unwrap();
        upsert_video(&conn, "fpLost", 5, None, &path("y.mkv"), "y.mkv").unwrap();

        let groups = find(&conn, thumbs.path()).unwrap();
        let summary: Vec<(u64, usize)> = groups.iter().map(|g| (g.reclaimable, g.copies.len())).collect();
        assert_eq!(summary, vec![(2000, 3), (10, 2)], "biggest savings first; missing copy dropped");

        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM video_files WHERE path LIKE '%big-gone%'"), 0, "stale path forgotten");
        assert_eq!(count("SELECT COUNT(*) FROM video_files WHERE path LIKE '%old-place%'"), 0);
        assert_eq!(count(&format!("SELECT COUNT(*) FROM videos WHERE id = {lost}")), 1, "no copy left: record kept");
    }
}
