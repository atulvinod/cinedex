use crate::drives::{self, DriveUsage, HealthCleanup, LibraryHealth, RepointCheck};
use crate::error::{Error, Result};
use crate::state::AppState;
use std::path::Path;
use tauri::State;

fn connected(letter: &str) -> bool {
    Path::new(&format!("{letter}\\")).exists()
}

/// Repairs only apply to drives that aren't connected; a connected drive's entries are live.
fn require_offline(letter: &str) -> Result<()> {
    if connected(letter) {
        return Err(Error::msg(format!("{letter} is connected; this only applies to drives that aren't")));
    }
    Ok(())
}

#[tauri::command]
pub async fn drive_overview(state: State<'_, AppState>) -> Result<Vec<DriveUsage>> {
    let live = crate::commands::fs::drives();
    let db = state.shared.db();
    let _ = drives::record_snapshots(&db, &live);
    drives::overview(&db, connected)
}

#[tauri::command]
pub async fn library_health(state: State<'_, AppState>) -> Result<LibraryHealth> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || drives::check_health(&shared.db(), &shared.thumbs_dir))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn clean_library_health(state: State<'_, AppState>) -> Result<HealthCleanup> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || drives::clean_health(&shared.db(), &shared.thumbs_dir))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn check_repoint(state: State<'_, AppState>, from: String, to: String) -> Result<RepointCheck> {
    let (from, to) = (drives::parse_letter(&from)?, drives::parse_letter(&to)?);
    require_offline(&from)?;
    if !connected(&to) {
        return Err(Error::msg(format!("{to} isn't connected")));
    }
    drives::repoint_check(&state.shared.db(), &from, &to, |p| p.exists())
}

#[tauri::command]
pub async fn repoint_drive(state: State<'_, AppState>, from: String, to: String) -> Result<usize> {
    let (from, to) = (drives::parse_letter(&from)?, drives::parse_letter(&to)?);
    require_offline(&from)?;
    if from == to || !connected(&to) {
        return Err(Error::msg(format!("Pick a different, connected drive than {from}")));
    }
    let moved = drives::repoint(&mut state.shared.db(), &from, &to)?;
    state.visual.wake();
    state.faces.wake();
    Ok(moved)
}

#[tauri::command]
pub async fn forget_drive(state: State<'_, AppState>, letter: String) -> Result<usize> {
    let letter = drives::parse_letter(&letter)?;
    require_offline(&letter)?;
    let removed = drives::forget_drive(&state.shared.db(), &state.shared.thumbs_dir, &letter)?;
    state.visual.wake();
    state.faces.wake();
    Ok(removed)
}

/// Library entries on connected drives whose file is gone (deleted outside Cinedex).
#[tauri::command]
pub async fn find_missing(state: State<'_, AppState>, include: Vec<String>) -> Result<crate::missing::MissingReport> {
    let shared = state.shared.clone();
    // Reading the library first keeps the database free while the disks are checked.
    tauri::async_runtime::spawn_blocking(move || {
        let rows = crate::missing::load(&shared.db())?;
        Ok(crate::missing::check(rows, connected, |p| p.exists(), &include))
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

/// Forget the given missing files; each is checked again first.
#[tauri::command]
pub async fn clean_missing(state: State<'_, AppState>, paths: Vec<String>) -> Result<crate::missing::Cleanup> {
    let shared = state.shared.clone();
    let cleanup = tauri::async_runtime::spawn_blocking(move || crate::missing::clean(&shared.db(), &shared.thumbs_dir, &paths, connected, |p| p.exists()))
        .await
        .map_err(|e| Error::msg(e.to_string()))??;
    state.visual.wake();
    state.faces.wake();
    Ok(cleanup)
}
