use crate::error::{Error, Result};
use crate::library::normalize_path;
use crate::state::{set_setting, AppState};
use crate::indexer::ScanStatus;
use crate::tools::{self, ToolStatus};
use rusqlite::params;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use tauri::State;

const ALLOWED_KEYS: &[&str] = &[
    "potplayer_path",
    "mpv_path",
    "vlc_path",
    "ffmpeg_path",
    "ffprobe_path",
    "preferred_player",
    "watched_threshold",
    "view_mode",
    // "off" hides visual search everywhere (and its indexing is paused).
    "visual_search",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Favorite {
    pub id: i64,
    pub path: String,
    pub label: String,
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<HashMap<String, String>> {
    let db = state.shared.db();
    let mut stmt = db.prepare("SELECT key, value FROM settings")?;
    let map = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(map)
}

#[tauri::command]
pub async fn set_settings(state: State<'_, AppState>, values: HashMap<String, String>) -> Result<()> {
    let db = state.shared.db();
    for (k, v) in values {
        if !ALLOWED_KEYS.contains(&k.as_str()) {
            return Err(Error::msg(format!("Unknown setting: {k}")));
        }
        set_setting(&db, &k, v.trim())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn tool_status(state: State<'_, AppState>) -> Result<Vec<ToolStatus>> {
    Ok(tools::status(&state.shared.db()))
}

#[tauri::command]
pub async fn thumbnail_cache_size(state: State<'_, AppState>) -> Result<u64> {
    let dir = &state.shared.thumbs_dir;
    Ok(std::fs::read_dir(dir)?
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum())
}

/// Whether Cinedex starts (in the tray, to index) when you sign in to Windows.
#[tauri::command]
pub async fn get_autostart() -> Result<bool> {
    Ok(crate::autostart::enabled())
}

#[tauri::command]
pub async fn set_autostart(enabled: bool) -> Result<()> {
    crate::autostart::set(enabled)
}

/// Whether Explorer's right-click menu has "Add to Cinedex watchlist".
#[tauri::command]
pub async fn get_shell_menu() -> Result<bool> {
    Ok(crate::shellmenu::enabled())
}

#[tauri::command]
pub async fn set_shell_menu(enabled: bool) -> Result<()> {
    crate::shellmenu::set(enabled)
}

#[tauri::command]
pub async fn clear_thumbnail_cache(state: State<'_, AppState>) -> Result<()> {
    for e in std::fs::read_dir(&state.shared.thumbs_dir)?.flatten() {
        // Visual search frames and faces stay: they can only be made again by indexing again.
        let name = e.file_name().to_string_lossy().to_string();
        if !name.contains("-v") && !name.contains("-f") {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(())
}

// ---------- favorites ----------

#[tauri::command]
pub async fn list_favorites(state: State<'_, AppState>) -> Result<Vec<Favorite>> {
    let db = state.shared.db();
    let mut stmt = db.prepare("SELECT id, path, label FROM favorite_folders ORDER BY sort_order, label COLLATE NOCASE")?;
    let favs = stmt
        .query_map([], |r| Ok(Favorite { id: r.get(0)?, path: r.get(1)?, label: r.get(2)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(favs)
}

#[tauri::command]
pub async fn add_favorite(state: State<'_, AppState>, path: String) -> Result<()> {
    let path = normalize_path(&path);
    let label = Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    let db = state.shared.db();
    let order: i64 = db.query_row("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM favorite_folders", [], |r| r.get(0))?;
    db.execute(
        "INSERT OR IGNORE INTO favorite_folders(path, label, sort_order) VALUES (?1, ?2, ?3)",
        params![path, label, order],
    )?;
    // Index the whole tree in the background so search covers it right away.
    state.indexer.scan(Path::new(&path).to_path_buf());
    state.watcher.refresh();
    Ok(())
}

#[tauri::command]
pub async fn remove_favorite(state: State<'_, AppState>, path: String) -> Result<()> {
    state
        .shared
        .db()
        .execute("DELETE FROM favorite_folders WHERE path = ?", [normalize_path(&path)])?;
    state.watcher.refresh();
    Ok(())
}

// ---------- background scan ----------

pub fn favorite_paths(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT path FROM favorite_folders ORDER BY sort_order")?;
    let paths = stmt.query_map([], |r| r.get(0))?.collect();
    paths
}

/// Recursively index a folder tree in the background.
#[tauri::command]
pub async fn scan_folder(state: State<'_, AppState>, path: String) -> Result<()> {
    let path = normalize_path(&path);
    if !Path::new(&path).is_dir() {
        return Err(Error::msg(format!("Folder not found: {path}")));
    }
    state.indexer.scan(Path::new(&path).to_path_buf());
    Ok(())
}

/// Rescan every favorite folder that's currently reachable.
#[tauri::command]
pub async fn scan_favorites(state: State<'_, AppState>) -> Result<usize> {
    let paths = favorite_paths(&state.shared.db())?;
    let reachable: Vec<_> = paths.iter().filter(|p| Path::new(p).is_dir()).collect();
    for p in &reachable {
        state.indexer.scan(Path::new(p).to_path_buf());
    }
    Ok(reachable.len())
}

#[tauri::command]
pub async fn scan_status(state: State<'_, AppState>) -> Result<ScanStatus> {
    Ok(state.indexer.status())
}
