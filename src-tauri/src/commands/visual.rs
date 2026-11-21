//! Visual search: search the library by what's on screen.
use crate::error::{Error, Result};
use crate::state::AppState;
use crate::visual::{VisualHit, VisualStatus};
use tauri::State;

#[tauri::command]
pub async fn visual_status(state: State<'_, AppState>) -> Result<VisualStatus> {
    Ok(state.visual.status())
}

/// Download the model (about 600 MB, in the background); indexing starts when it's done.
#[tauri::command]
pub async fn visual_download_model(state: State<'_, AppState>) -> Result<()> {
    state.visual.download(state.shared.clone());
    Ok(())
}

#[tauri::command]
pub async fn visual_cancel_download(state: State<'_, AppState>) -> Result<()> {
    state.visual.cancel_download();
    Ok(())
}

/// Pause or resume indexing.
#[tauri::command]
pub async fn visual_set_enabled(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    state.visual.set_enabled(&state.shared, enabled)
}

#[tauri::command]
pub async fn visual_start(state: State<'_, AppState>) -> Result<()> {
    state.visual.start_indexing(&state.shared)
}

#[tauri::command]
pub async fn visual_pause(state: State<'_, AppState>) -> Result<()> {
    state.visual.pause_indexing(&state.shared)
}

#[tauri::command]
pub async fn visual_stop(state: State<'_, AppState>) -> Result<()> {
    state.visual.stop_indexing(&state.shared)
}

#[tauri::command]
pub async fn visual_search(state: State<'_, AppState>, query: String) -> Result<Vec<VisualHit>> {
    let (visual, shared) = (state.visual.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || visual.search(&shared, query.trim()))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn visual_similar(state: State<'_, AppState>, video_id: i64) -> Result<Vec<VisualHit>> {
    let (visual, shared) = (state.visual.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || visual.similar(&shared, video_id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Start (or re-run when `force` is true) the background visual duplicate comparison across indexed videos.
#[tauri::command]
pub async fn visual_scan_duplicates(state: State<'_, AppState>, force: bool) -> Result<()> {
    state.visual.scan_duplicates(state.shared.clone(), force);
    Ok(())
}
