use crate::error::{Error, Result};
use crate::library::{ensure_indexed, load_video, normalize_path};
use crate::player::{launch, PlayRequest};
use crate::state::{watched_threshold, AppState};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

/// Seconds to resume from: the last position, unless it's near the start or the end.
fn resume_point(last: Option<f64>, duration: Option<f64>, threshold: f64) -> f64 {
    match (last, duration) {
        (Some(p), Some(d)) if p > 10.0 && p / d < threshold => (p - 3.0).max(0.0),
        (Some(p), None) if p > 10.0 => (p - 3.0).max(0.0),
        _ => 0.0,
    }
}

/// Play by file path (from the browser) or by video id (from history/labels/search).
#[tauri::command]
pub async fn play(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
    video_id: Option<i64>,
    subtitle: Option<String>,
    from_start: Option<bool>,
    start_s: Option<f64>,
) -> Result<()> {
    let shared = state.shared.clone();
    let requested = path.map(|p| normalize_path(&p));
    let video_id = match (video_id, &requested) {
        (Some(id), _) => id,
        (None, Some(p)) => {
            let (s, p) = (shared.clone(), p.clone());
            tauri::async_runtime::spawn_blocking(move || ensure_indexed(&s, Path::new(&p)))
                .await
                .map_err(|e| Error::msg(e.to_string()))??
        }
        (None, None) => return Err(Error::msg("Nothing to play")),
    };
    let (video, threshold) = {
        let db = shared.db();
        (load_video(&db, &shared.thumbs_dir, video_id)?, watched_threshold(&db))
    };
    let video = video.ok_or_else(|| Error::msg("Video not found in library"))?;
    // Prefer the exact file the user clicked (it may be one of several identical copies).
    let path = requested
        .filter(|p| Path::new(p).is_file())
        .or_else(|| video.path.clone().filter(|_| video.online))
        .ok_or_else(|| Error::msg(format!("\"{}\" is offline — its drive or folder isn't available", video.filename)))?;
    shared
        .db()
        .execute("UPDATE videos SET last_known_path = ?1 WHERE id = ?2", rusqlite::params![path, video_id])?;

    // No subtitle chosen for this play: use the one linked to the video, if any.
    let subtitle = match subtitle {
        Some(s) => Some(s),
        None => crate::sublinks::for_playback(&shared.db(), video_id)?,
    };
    let start_s = if let Some(at) = start_s {
        at.max(0.0)
    } else if from_start.unwrap_or(false) {
        0.0
    } else {
        resume_point(video.last_position_s, video.duration_s, threshold)
    };
    launch(
        shared,
        app,
        PlayRequest { video_id, path: PathBuf::from(path), start_s, subtitle: subtitle.map(PathBuf::from) },
    )
}

#[cfg(test)]
mod tests {
    use super::resume_point;

    #[test]
    fn resume_rules() {
        assert_eq!(resume_point(None, Some(100.0), 0.9), 0.0);
        assert_eq!(resume_point(Some(5.0), Some(100.0), 0.9), 0.0);
        assert_eq!(resume_point(Some(50.0), Some(100.0), 0.9), 47.0);
        assert_eq!(resume_point(Some(95.0), Some(100.0), 0.9), 0.0);
        assert_eq!(resume_point(Some(50.0), None, 0.9), 47.0);
    }
}
