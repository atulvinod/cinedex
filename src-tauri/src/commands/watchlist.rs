//! Watchlist & playlists: ordered to-do lists of videos and folders.
//! Playlist #1 ("Watchlist") is the built-in default list; users can create additional playlists
//! and items can belong to multiple playlists independently.
use crate::error::{Error, Result};
use crate::library::{load_videos, normalize_path, now, LibraryVideo};
use crate::srt::is_video;
use crate::state::AppState;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use tauri::State;

pub const DEFAULT_PLAYLIST_ID: i64 = 1;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub count: usize,
    pub remaining: usize,
    pub is_default: bool,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistMembership {
    pub playlist_id: i64,
    pub video_ids: Vec<i64>,
    pub folders: Vec<String>,
}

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
    pub playlist_id: i64,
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

pub fn list_all_playlists(conn: &Connection) -> Result<Vec<Playlist>> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.name,
                COUNT(w.id),
                SUM(CASE WHEN w.id IS NOT NULL AND w.done = 0 THEN 1 ELSE 0 END)
         FROM playlists p
         LEFT JOIN watchlist w ON w.playlist_id = p.id
         GROUP BY p.id
         ORDER BY p.position, p.id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            Ok(Playlist {
                id,
                name: r.get(1)?,
                count: r.get::<_, i64>(2)? as usize,
                remaining: r.get::<_, Option<i64>>(3)?.unwrap_or(0) as usize,
                is_default: id == DEFAULT_PLAYLIST_ID,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

pub fn create_new_playlist(conn: &Connection, name: &str) -> Result<Playlist> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::msg("Playlist name cannot be empty"));
    }
    let pos: i64 = conn.query_row("SELECT COALESCE(MAX(position), 0) + 1 FROM playlists", [], |r| r.get(0))?;
    let ts = now();
    let id: i64 = conn
        .query_row(
            "INSERT INTO playlists(name, position, created_at) VALUES (?1, ?2, ?3) RETURNING id",
            params![name, pos, ts],
            |r| r.get(0),
        )
        .map_err(|e| match e {
            rusqlite::Error::SqliteFailure(err, _) if err.code == rusqlite::ErrorCode::ConstraintViolation => {
                Error::msg(format!("A playlist named \"{name}\" already exists"))
            }
            other => other.into(),
        })?;
    Ok(Playlist { id, name: name.to_string(), count: 0, remaining: 0, is_default: false })
}

pub fn rename_existing_playlist(conn: &Connection, id: i64, name: &str) -> Result<()> {
    if id == DEFAULT_PLAYLIST_ID {
        return Err(Error::msg("The default Watchlist can't be renamed"));
    }
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::msg("Playlist name cannot be empty"));
    }
    conn.execute("UPDATE playlists SET name = ?1 WHERE id = ?2", params![name, id])
        .map_err(|e| match e {
            rusqlite::Error::SqliteFailure(err, _) if err.code == rusqlite::ErrorCode::ConstraintViolation => {
                Error::msg(format!("A playlist named \"{name}\" already exists"))
            }
            other => other.into(),
        })?;
    Ok(())
}

pub fn delete_existing_playlist(conn: &Connection, id: i64) -> Result<()> {
    if id == DEFAULT_PLAYLIST_ID {
        return Err(Error::msg("The default Watchlist can't be deleted"));
    }
    conn.execute("DELETE FROM playlists WHERE id = ?1", [id])?;
    Ok(())
}

pub fn memberships(conn: &Connection) -> Result<Vec<PlaylistMembership>> {
    let playlists = list_all_playlists(conn)?;
    let mut map: HashMap<i64, PlaylistMembership> = playlists
        .iter()
        .map(|p| {
            (
                p.id,
                PlaylistMembership { playlist_id: p.id, video_ids: Vec::new(), folders: Vec::new() },
            )
        })
        .collect();
    let mut stmt = conn.prepare("SELECT playlist_id, video_id, folder_path FROM watchlist")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<String>>(2)?)))?;
    for row in rows {
        let (pid, vid, folder) = row?;
        if let Some(m) = map.get_mut(&pid) {
            if let Some(id) = vid {
                m.video_ids.push(id);
            }
            if let Some(f) = folder {
                m.folders.push(f);
            }
        }
    }
    Ok(playlists.into_iter().filter_map(|p| map.remove(&p.id)).collect())
}

/// Add videos and folders that aren't already in `playlist_id`, at the top of that list (keeping
/// the batch's own order). Returns how many were added.
pub fn add_to_playlist(conn: &Connection, playlist_id: i64, video_ids: &[i64], folders: &[String]) -> Result<usize> {
    // Positions just above the current first item; they may go negative, which is fine.
    let top: i64 = conn.query_row(
        "SELECT COALESCE(MIN(position), 0) FROM watchlist WHERE playlist_id = ?1",
        [playlist_id],
        |r| r.get(0),
    )?;
    let mut next = top - (video_ids.len() + folders.len()) as i64;
    let ts = now();
    let mut added = 0;
    for id in video_ids {
        added += conn.execute(
            "INSERT OR IGNORE INTO watchlist(playlist_id, video_id, position, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, id, next, ts],
        )?;
        next += 1;
    }
    for f in folders {
        added += conn.execute(
            "INSERT OR IGNORE INTO watchlist(playlist_id, folder_path, position, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, normalize_path(f), next, ts],
        )?;
        next += 1;
    }
    Ok(added)
}

/// Add videos and folders to the default Watchlist.
pub fn add(conn: &Connection, video_ids: &[i64], folders: &[String]) -> Result<usize> {
    add_to_playlist(conn, DEFAULT_PLAYLIST_ID, video_ids, folders)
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
    let mut msg = if added.is_empty() {
        "Nothing new added".to_string()
    } else {
        format!("Added {} to your watchlist", added.join(" and "))
    };
    if i.already > 0 {
        msg.push_str(&format!(" · {} already on it", i.already));
    }
    if i.skipped > 0 {
        msg.push_str(&format!(" · {} skipped (not a video or folder)", i.skipped));
    }
    msg
}

/// Rewrite positions in `playlist_id` to follow `ids`; items not mentioned keep their relative order.
pub fn reorder_in_playlist(conn: &mut Connection, playlist_id: i64, ids: &[i64]) -> Result<()> {
    let mut all: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM watchlist WHERE playlist_id = ?1 ORDER BY position, id")?;
        let rows = stmt.query_map([playlist_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    all.retain(|id| !ids.contains(id));
    let tx = conn.transaction()?;
    for (pos, id) in ids.iter().chain(all.iter()).enumerate() {
        tx.execute(
            "UPDATE watchlist SET position = ?1 WHERE id = ?2 AND playlist_id = ?3",
            params![pos as i64, id, playlist_id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn list_in_playlist(conn: &Connection, thumbs_dir: &Path, playlist_id: i64) -> Result<Vec<WatchItem>> {
    let rows: Vec<(i64, i64, Option<i64>, Option<String>, bool, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, playlist_id, video_id, folder_path, done, added_at
             FROM watchlist WHERE playlist_id = ?1 ORDER BY position, id",
        )?;
        let rows = stmt
            .query_map([playlist_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let ids: Vec<String> = rows.iter().filter_map(|r| r.2).map(|id| id.to_string()).collect();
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
        .map(|(id, playlist_id, video_id, folder, done, added_at)| WatchItem {
            id,
            playlist_id,
            done,
            added_at,
            video: video_id.and_then(|v| videos.remove(&v)),
            folder: folder.as_deref().map(folder_info),
        })
        .collect())
}

#[tauri::command]
pub async fn list_playlists(state: State<'_, AppState>) -> Result<Vec<Playlist>> {
    list_all_playlists(&state.shared.db())
}

#[tauri::command]
pub async fn create_playlist(state: State<'_, AppState>, name: String) -> Result<Playlist> {
    create_new_playlist(&state.shared.db(), &name)
}

#[tauri::command]
pub async fn rename_playlist(state: State<'_, AppState>, id: i64, name: String) -> Result<()> {
    rename_existing_playlist(&state.shared.db(), id, &name)
}

#[tauri::command]
pub async fn delete_playlist(state: State<'_, AppState>, id: i64) -> Result<()> {
    delete_existing_playlist(&state.shared.db(), id)
}

#[tauri::command]
pub async fn playlist_memberships(state: State<'_, AppState>) -> Result<Vec<PlaylistMembership>> {
    memberships(&state.shared.db())
}

#[tauri::command]
pub async fn list_watchlist(state: State<'_, AppState>, playlist_id: Option<i64>) -> Result<Vec<WatchItem>> {
    list_in_playlist(&state.shared.db(), &state.shared.thumbs_dir, playlist_id.unwrap_or(DEFAULT_PLAYLIST_ID))
}

#[tauri::command]
pub async fn add_to_watchlist(
    state: State<'_, AppState>,
    video_ids: Vec<i64>,
    folders: Vec<String>,
    playlist_id: Option<i64>,
) -> Result<usize> {
    add_to_playlist(&state.shared.db(), playlist_id.unwrap_or(DEFAULT_PLAYLIST_ID), &video_ids, &folders)
}

#[tauri::command]
pub async fn remove_from_watchlist(
    state: State<'_, AppState>,
    ids: Vec<i64>,
    video_ids: Vec<i64>,
    folders: Vec<String>,
    playlist_id: Option<i64>,
) -> Result<()> {
    let db = state.shared.db();
    let pid = playlist_id.unwrap_or(DEFAULT_PLAYLIST_ID);
    for id in ids {
        db.execute("DELETE FROM watchlist WHERE id = ?", [id])?;
    }
    for id in video_ids {
        db.execute("DELETE FROM watchlist WHERE playlist_id = ?1 AND video_id = ?2", params![pid, id])?;
    }
    for f in folders {
        db.execute(
            "DELETE FROM watchlist WHERE playlist_id = ?1 AND folder_path = ?2",
            params![pid, normalize_path(&f)],
        )?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_watchlist_done(state: State<'_, AppState>, id: i64, done: bool) -> Result<()> {
    state.shared.db().execute("UPDATE watchlist SET done = ?1 WHERE id = ?2", params![done, id])?;
    Ok(())
}

#[tauri::command]
pub async fn reorder_watchlist(state: State<'_, AppState>, ids: Vec<i64>, playlist_id: Option<i64>) -> Result<()> {
    reorder_in_playlist(&mut state.shared.db(), playlist_id.unwrap_or(DEFAULT_PLAYLIST_ID), &ids)
}

/// Clear a playlist, or only the items already ticked off in it.
#[tauri::command]
pub async fn clear_watchlist(state: State<'_, AppState>, only_done: bool, playlist_id: Option<i64>) -> Result<()> {
    let pid = playlist_id.unwrap_or(DEFAULT_PLAYLIST_ID);
    if only_done {
        state.shared.db().execute("DELETE FROM watchlist WHERE playlist_id = ?1 AND done = 1", [pid])?;
    } else {
        state.shared.db().execute("DELETE FROM watchlist WHERE playlist_id = ?1", [pid])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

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

    fn order(conn: &Connection, playlist_id: i64) -> Vec<String> {
        let thumbs = tempfile::tempdir().unwrap();
        list_in_playlist(conn, thumbs.path(), playlist_id)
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
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["a.mkv", "b.mkv", "Shows"]);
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
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["b.mkv", "c.mkv", "a.mkv"]);
        // Re-adding an existing item doesn't move it; only the new one goes on top.
        add(&conn, &[ids[0], ids[3]], &[]).unwrap();
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["d.mkv", "b.mkv", "c.mkv", "a.mkv"]);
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
        reorder_in_playlist(&mut conn, DEFAULT_PLAYLIST_ID, &[ids[2], ids[0]]).unwrap();
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["Shows", "a.mkv", "b.mkv"]);

        conn.execute("DELETE FROM videos WHERE id = ?", [a]).unwrap();
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["Shows", "b.mkv"], "deleting a video drops it from the list");
    }

    #[test]
    fn multiple_playlists_are_independent_and_default_is_protected() {
        let conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fa", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fb", 1, None, "D:\\b.mkv", "b.mkv").unwrap();
        let favs = create_new_playlist(&conn, "Favorites").unwrap();
        assert!(create_new_playlist(&conn, "favorites").is_err(), "names are unique case-insensitively");
        assert!(delete_existing_playlist(&conn, DEFAULT_PLAYLIST_ID).is_err());
        assert!(rename_existing_playlist(&conn, DEFAULT_PLAYLIST_ID, "Other").is_err());

        // Same video can belong to both Watchlist and Favorites independently.
        add_to_playlist(&conn, DEFAULT_PLAYLIST_ID, &[a], &[]).unwrap();
        add_to_playlist(&conn, favs.id, &[a, b], &["D:\\Shows".into()]).unwrap();
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["a.mkv"]);
        assert_eq!(order(&conn, favs.id), vec!["a.mkv", "b.mkv", "Shows"]);

        rename_existing_playlist(&conn, favs.id, "Top Picks").unwrap();
        let all = list_all_playlists(&conn).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[1].name, "Top Picks");
        assert_eq!(all[1].count, 3);

        // Deleting a custom playlist removes its items without touching the default Watchlist.
        delete_existing_playlist(&conn, favs.id).unwrap();
        assert_eq!(order(&conn, DEFAULT_PLAYLIST_ID), vec!["a.mkv"]);
    }
}
