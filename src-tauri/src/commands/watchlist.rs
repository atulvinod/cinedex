//! Today's watchlist: an ordered to-do list of videos and folders.
use crate::error::Result;
use crate::library::{load_videos, normalize_path, now, LibraryVideo};
use crate::srt::is_video;
use crate::state::AppState;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchFolder {
    pub path: String,
    pub name: String,
    pub exists: bool,
    /// Videos directly inside (not counting subfolders).
    pub video_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    pub id: i64,
    pub done: bool,
    pub added_at: String,
    pub video: Option<LibraryVideo>,
    pub folder: Option<WatchFolder>,
}

fn folder_info(path: &str) -> WatchFolder {
    let p = Path::new(path);
    let entries = std::fs::read_dir(p).ok();
    WatchFolder {
        exists: entries.is_some(),
        video_count: entries
            .map(|rd| rd.flatten().filter(|e| is_video(&e.file_name().to_string_lossy())).count())
            .unwrap_or(0),
        name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string()),
        path: path.to_string(),
    }
}

/// Add videos and folders that aren't already listed, at the top of the list (keeping the
/// batch's own order). Returns how many were added.
pub fn add(conn: &Connection, video_ids: &[i64], folders: &[String]) -> Result<usize> {
    // Positions just above the current first item; they may go negative, which is fine.
    let top: i64 = conn.query_row("SELECT COALESCE(MIN(position), 0) FROM watchlist", [], |r| r.get(0))?;
    let mut next = top - (video_ids.len() + folders.len()) as i64;
    let ts = now();
    let mut added = 0;
    for id in video_ids {
        added += conn.execute(
            "INSERT OR IGNORE INTO watchlist(video_id, position, added_at) VALUES (?1, ?2, ?3)",
            params![id, next, ts],
        )?;
        next += 1;
    }
    for f in folders {
        added += conn.execute(
            "INSERT OR IGNORE INTO watchlist(folder_path, position, added_at) VALUES (?1, ?2, ?3)",
            params![normalize_path(f), next, ts],
        )?;
        next += 1;
    }
    Ok(added)
}

/// What adding files and folders from outside (Explorer's menu) did.
#[derive(Debug, Default, PartialEq)]
pub struct Intake {
    pub videos: usize,
    pub folders: usize,
    /// Already on the list.
    pub already: usize,
    /// Not a folder or a video, or not readable.
    pub skipped: usize,
    /// Videos newly put on the list, so their thumbnails and length can be made.
    pub new_files: Vec<std::path::PathBuf>,
}

/// Put folders and video files on the watchlist by path, adding videos to the library first.
pub fn add_paths(shared: &crate::state::Shared, paths: &[std::path::PathBuf]) -> Result<Intake> {
    let mut out = Intake::default();
    for path in paths {
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if path.is_dir() {
            if add(&shared.db(), &[], &[path.to_string_lossy().to_string()])? > 0 {
                out.folders += 1;
            } else {
                out.already += 1;
            }
        } else if path.is_file() && crate::srt::is_video(&name) {
            match crate::library::ensure_indexed(shared, path) {
                Ok(id) if add(&shared.db(), &[id], &[])? > 0 => {
                    out.videos += 1;
                    out.new_files.push(path.clone());
                }
                Ok(_) => out.already += 1,
                Err(_) => out.skipped += 1,
            }
        } else {
            out.skipped += 1;
        }
    }
    Ok(out)
}

/// A one-line summary of an [`Intake`] for a notification.
pub fn intake_message(i: &Intake) -> String {
    let n = |count: usize, one: &str, many: &str| format!("{count} {}", if count == 1 { one } else { many });
    let mut added = Vec::new();
    if i.videos > 0 {
        added.push(n(i.videos, "video", "videos"));
    }
    if i.folders > 0 {
        added.push(n(i.folders, "folder", "folders"));
    }
    let mut msg = if added.is_empty() { "Nothing new added".to_string() } else { format!("Added {} to your watchlist", added.join(" and ")) };
    if i.already > 0 {
        msg.push_str(&format!(" · {} already on it", i.already));
    }
    if i.skipped > 0 {
        msg.push_str(&format!(" · {} skipped (not a video or folder)", i.skipped));
    }
    msg
}

/// Rewrite positions to follow `ids`; items not mentioned keep their relative order after them.
pub fn reorder(conn: &mut Connection, ids: &[i64]) -> Result<()> {
    let mut all: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM watchlist ORDER BY position, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    all.retain(|id| !ids.contains(id));
    let tx = conn.transaction()?;
    for (pos, id) in ids.iter().chain(all.iter()).enumerate() {
        tx.execute("UPDATE watchlist SET position = ?1 WHERE id = ?2", params![pos as i64, id])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn list(conn: &Connection, thumbs_dir: &Path) -> Result<Vec<WatchItem>> {
    let rows: Vec<(i64, Option<i64>, Option<String>, bool, String)> = {
        let mut stmt = conn.prepare("SELECT id, video_id, folder_path, done, added_at FROM watchlist ORDER BY position, id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let ids: Vec<String> = rows.iter().filter_map(|r| r.1).map(|id| id.to_string()).collect();
    let mut videos: HashMap<i64, LibraryVideo> = if ids.is_empty() {
        HashMap::new()
    } else {
        load_videos(conn, thumbs_dir, &format!("v.id IN ({})", ids.join(",")), &[], "")?
            .into_iter()
            .map(|v| (v.id, v))
            .collect()
    };
    Ok(rows
        .into_iter()
        .map(|(id, video_id, folder, done, added_at)| WatchItem {
            id,
            done,
            added_at,
            video: video_id.and_then(|v| videos.remove(&v)),
            folder: folder.as_deref().map(folder_info),
        })
        .collect())
}

#[tauri::command]
pub async fn list_watchlist(state: State<'_, AppState>) -> Result<Vec<WatchItem>> {
    list(&state.shared.db(), &state.shared.thumbs_dir)
}

#[tauri::command]
pub async fn add_to_watchlist(state: State<'_, AppState>, video_ids: Vec<i64>, folders: Vec<String>) -> Result<usize> {
    add(&state.shared.db(), &video_ids, &folders)
}

#[tauri::command]
pub async fn remove_from_watchlist(
    state: State<'_, AppState>,
    ids: Vec<i64>,
    video_ids: Vec<i64>,
    folders: Vec<String>,
) -> Result<()> {
    let db = state.shared.db();
    for id in ids {
        db.execute("DELETE FROM watchlist WHERE id = ?", [id])?;
    }
    for id in video_ids {
        db.execute("DELETE FROM watchlist WHERE video_id = ?", [id])?;
    }
    for f in folders {
        db.execute("DELETE FROM watchlist WHERE folder_path = ?", [normalize_path(&f)])?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_watchlist_done(state: State<'_, AppState>, id: i64, done: bool) -> Result<()> {
    state.shared.db().execute("UPDATE watchlist SET done = ?1 WHERE id = ?2", params![done, id])?;
    Ok(())
}

#[tauri::command]
pub async fn reorder_watchlist(state: State<'_, AppState>, ids: Vec<i64>) -> Result<()> {
    reorder(&mut state.shared.db(), &ids)
}

/// Clear the whole list, or only the items already ticked off.
#[tauri::command]
pub async fn clear_watchlist(state: State<'_, AppState>, only_done: bool) -> Result<()> {
    let sql = if only_done { "DELETE FROM watchlist WHERE done = 1" } else { "DELETE FROM watchlist" };
    state.shared.db().execute(sql, [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn adds_folders_and_videos_by_path() {
        let dir = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = crate::state::Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf());
        let video = dir.path().join("clip.mkv");
        std::fs::write(&video, b"some video bytes").unwrap();
        let notes = dir.path().join("notes.txt");
        std::fs::write(&notes, b"text").unwrap();
        let first = add_paths(&shared, &[video.clone(), dir.path().to_path_buf(), notes]).unwrap();
        assert_eq!((first.videos, first.folders, first.already, first.skipped), (1, 1, 0, 1));
        assert_eq!(first.new_files, vec![video.clone()]);
        assert_eq!(intake_message(&first), "Added 1 video and 1 folder to your watchlist · 1 skipped (not a video or folder)");
        let again = add_paths(&shared, &[video]).unwrap();
        assert_eq!((again.videos, again.already), (0, 1));
        assert_eq!(intake_message(&again), "Nothing new added · 1 already on it");
    }

    use super::*;
    use crate::library::upsert_video;

    fn order(conn: &Connection) -> Vec<String> {
        let thumbs = tempfile::tempdir().unwrap();
        list(conn, thumbs.path())
            .unwrap()
            .into_iter()
            .map(|i| i.video.map(|v| v.filename).or(i.folder.map(|f| f.name)).unwrap())
            .collect()
    }

    #[test]
    fn adds_without_duplicates_and_keeps_order() {
        let conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fa", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fb", 1, None, "D:\\b.mkv", "b.mkv").unwrap();
        assert_eq!(add(&conn, &[a, b], &["D:\\Shows".into()]).unwrap(), 3);
        assert_eq!(add(&conn, &[a], &["d:/shows".into()]).unwrap(), 0, "duplicates ignored");
        assert_eq!(order(&conn), vec!["a.mkv", "b.mkv", "Shows"]);
    }

    #[test]
    fn new_items_go_on_top_in_batch_order() {
        let conn = crate::db::open_in_memory().unwrap();
        let ids: Vec<i64> = ["a", "b", "c", "d"]
            .iter()
            .map(|n| upsert_video(&conn, &format!("f{n}"), 1, None, &format!("D:\\{n}.mkv"), &format!("{n}.mkv")).unwrap())
            .collect();
        add(&conn, &[ids[0]], &[]).unwrap();
        add(&conn, &[ids[1], ids[2]], &[]).unwrap();
        assert_eq!(order(&conn), vec!["b.mkv", "c.mkv", "a.mkv"]);
        // Re-adding an existing item doesn't move it; only the new one goes on top.
        add(&conn, &[ids[0], ids[3]], &[]).unwrap();
        assert_eq!(order(&conn), vec!["d.mkv", "b.mkv", "c.mkv", "a.mkv"]);
    }

    #[test]
    fn reorders_and_follows_deleted_videos() {
        let mut conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fa", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fb", 1, None, "D:\\b.mkv", "b.mkv").unwrap();
        add(&conn, &[a, b], &["D:\\Shows".into()]).unwrap();
        let ids: Vec<i64> = conn
            .prepare("SELECT id FROM watchlist ORDER BY position")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        reorder(&mut conn, &[ids[2], ids[0]]).unwrap();
        assert_eq!(order(&conn), vec!["Shows", "a.mkv", "b.mkv"]);

        conn.execute("DELETE FROM videos WHERE id = ?", [a]).unwrap();
        assert_eq!(order(&conn), vec!["Shows", "b.mkv"], "deleting a video drops it from the list");
    }
}
