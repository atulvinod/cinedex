//! People: faces found in videos, grouped by person.
use crate::error::{Error, Result};
use crate::faces::{Appearance, Companion, PersonSummary, UnknownFaces, FacesStatus, NameSuggestion, Person, RecentPerson, SimilarPerson, VideoPerson};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn faces_status(state: State<'_, AppState>) -> Result<FacesStatus> {
    Ok(state.faces.status())
}

/// Download the face models (about 190 MB, in the background); indexing starts when done.
#[tauri::command]
pub async fn faces_download_model(state: State<'_, AppState>) -> Result<()> {
    state.faces.download(state.shared.clone());
    Ok(())
}

#[tauri::command]
pub async fn faces_cancel_download(state: State<'_, AppState>) -> Result<()> {
    state.faces.cancel_download();
    Ok(())
}

#[tauri::command]
pub async fn faces_set_enabled(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    state.faces.set_enabled(&state.shared, enabled)
}

#[tauri::command]
pub async fn faces_start(state: State<'_, AppState>) -> Result<()> {
    state.faces.start_indexing(&state.shared)
}

#[tauri::command]
pub async fn faces_pause(state: State<'_, AppState>) -> Result<()> {
    state.faces.pause_indexing(&state.shared)
}

#[tauri::command]
pub async fn faces_stop(state: State<'_, AppState>) -> Result<()> {
    state.faces.stop_indexing(&state.shared)
}

#[tauri::command]
pub async fn list_people(state: State<'_, AppState>) -> Result<Vec<Person>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.people(&shared))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn get_person(state: State<'_, AppState>, id: i64) -> Result<Option<Person>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.person(&shared, id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn person_appearances(state: State<'_, AppState>, id: i64) -> Result<Vec<Appearance>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.appearances(&shared, id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Recently added videos whose faces didn't match anyone you've named, for Home.
#[tauri::command]
pub async fn unknown_faces(state: State<'_, AppState>) -> Result<Vec<UnknownFaces>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.unknown_faces(&shared, 30, 20))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Everyone you've named, with what their card on the People page shows.
#[tauri::command]
pub async fn people_summaries(state: State<'_, AppState>) -> Result<Vec<PersonSummary>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.summaries(&shared))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Who else is in this person's videos, the most shared first.
#[tauri::command]
pub async fn person_companions(state: State<'_, AppState>, id: i64) -> Result<Vec<Companion>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.companions(&shared, id, 6, 3))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// People in the videos you've watched lately, for Home.
#[tauri::command]
pub async fn recently_watched_people(state: State<'_, AppState>) -> Result<Vec<RecentPerson>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.recently_watched(&shared, 20, 3))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Likely names for a person, from their videos' file and folder names.
#[tauri::command]
pub async fn name_suggestions(state: State<'_, AppState>, id: i64) -> Result<Vec<NameSuggestion>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.name_suggestions(&shared, id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Everyone else, the most alike to this person first (for merging).
#[tauri::command]
pub async fn similar_people(state: State<'_, AppState>, id: i64) -> Result<Vec<SimilarPerson>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.similar_people(&shared, id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn people_in_video(state: State<'_, AppState>, video_id: i64) -> Result<Vec<VideoPerson>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.in_video(&shared, video_id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn rename_person(state: State<'_, AppState>, id: i64, name: Option<String>) -> Result<()> {
    state.faces.rename(id, name)
}

#[tauri::command]
pub async fn set_person_cover(state: State<'_, AppState>, id: i64, cover: Option<String>) -> Result<()> {
    state.faces.set_cover(id, cover)
}

#[tauri::command]
pub async fn hide_person(state: State<'_, AppState>, id: i64, hidden: bool) -> Result<()> {
    state.faces.set_hidden(id, hidden)
}

#[tauri::command]
pub async fn merge_people(state: State<'_, AppState>, into: i64, others: Vec<i64>) -> Result<()> {
    state.faces.merge(into, &others)
}

/// "Not this person": the appearance becomes a separate person. Returns that person's id.
#[tauri::command]
pub async fn split_appearance(state: State<'_, AppState>, appearance_id: i64) -> Result<i64> {
    state.faces.split_off(appearance_id)
}

#[tauri::command]
pub async fn create_person(state: State<'_, AppState>, name: String) -> Result<Person> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.create_person(&shared, &name))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn add_people_to_videos(state: State<'_, AppState>, video_ids: Vec<i64>, person_ids: Vec<i64>) -> Result<()> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.add_to_videos(&shared, &video_ids, &person_ids))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Tag every video in `folders` (and optionally subfolders) with `person_ids`, indexing any
/// videos that haven't been seen yet. Returns how many distinct videos were tagged.
#[tauri::command]
pub async fn add_people_to_folders(
    state: State<'_, AppState>,
    folders: Vec<String>,
    person_ids: Vec<i64>,
    recursive: bool,
) -> Result<usize> {
    let ids = crate::commands::library::index_folder_videos(&state, folders, recursive).await?;
    let n = ids.len();
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.add_to_videos(&shared, &ids, &person_ids))
        .await
        .map_err(|e| Error::msg(e.to_string()))??;
    Ok(n)
}

#[tauri::command]
pub async fn remove_people_from_videos(state: State<'_, AppState>, video_ids: Vec<i64>, person_ids: Vec<i64>) -> Result<()> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.remove_from_videos(&shared, &video_ids, &person_ids))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
pub async fn add_person_tags(state: State<'_, AppState>, person_ids: Vec<i64>, tag_ids: Vec<i64>) -> Result<()> {
    state.faces.add_tags(&person_ids, &tag_ids)
}

#[tauri::command]
pub async fn remove_person_tags(state: State<'_, AppState>, person_ids: Vec<i64>, tag_ids: Vec<i64>) -> Result<()> {
    state.faces.remove_tags(&person_ids, &tag_ids)
}

#[tauri::command]
pub async fn people_by_tag(state: State<'_, AppState>, tag_id: i64) -> Result<Vec<Person>> {
    let (faces, shared) = (state.faces.clone(), state.shared.clone());
    tauri::async_runtime::spawn_blocking(move || faces.people_by_tag(&shared, tag_id))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}
