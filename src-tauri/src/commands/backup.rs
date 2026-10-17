use crate::backup::{self, BackupSummary};
use crate::error::Result;
use crate::state::AppState;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    /// Folder holding automatic backups and pre-restore safety copies.
    pub dir: String,
    pub last_auto: Option<String>,
    pub auto_count: usize,
    pub keep: usize,
}

#[tauri::command]
pub async fn backup_status(state: State<'_, AppState>) -> Result<BackupStatus> {
    let autos = backup::list_auto(&state.backups_dir);
    Ok(BackupStatus {
        dir: state.backups_dir.to_string_lossy().to_string(),
        last_auto: autos.first().map(|(_, t)| DateTime::<Utc>::from(*t).to_rfc3339()),
        auto_count: autos.len(),
        keep: backup::AUTO_KEEP,
    })
}

#[tauri::command]
pub async fn create_backup(state: State<'_, AppState>, path: String) -> Result<BackupSummary> {
    backup::snapshot(&state.shared.db(), Path::new(&path))
}

#[tauri::command]
pub async fn inspect_backup(path: String) -> Result<BackupSummary> {
    backup::inspect(Path::new(&path))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub summary: BackupSummary,
    /// Copy of the library as it was just before restoring.
    pub safety_copy: String,
}

#[tauri::command]
pub async fn restore_backup(state: State<'_, AppState>, path: String) -> Result<RestoreResult> {
    let mut db = state.shared.db();
    let safety = backup::restore(&mut db, Path::new(&path), &state.backups_dir)?;
    Ok(RestoreResult { summary: backup::summarize(&db), safety_copy: safety.to_string_lossy().to_string() })
}
