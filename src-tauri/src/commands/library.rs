use crate::error::{Error, Result};
use crate::library::{ensure_indexed, forget_video, load_video, load_videos, normalize_path, LibraryVideo, Tag};
use crate::indexer::is_hidden_dir;
use crate::query;
use crate::srt::is_video;
use crate::state::AppState;
use rusqlite::{params, ToSql};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

const TAG_COLORS: &[&str] = &[
    "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagWithCount {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub count: i64,
    pub people_count: i64,
    /// Up to three fingerprints of tagged videos that have thumbnails, for collection previews.
    pub thumbs: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeData {
    pub continue_watching: Vec<LibraryVideo>,
    pub recent: Vec<LibraryVideo>,
    /// Newest to the library first.
    pub recently_added: Vec<LibraryVideo>,
    pub added_this_week: i64,
    /// Files over a year old that were never played; a different handful each day.
    pub rediscover: Vec<LibraryVideo>,
}

/// Videos per Home row.
const HOME_ROW: i64 = 20;

// ---------- videos ----------

#[tauri::command]
pub async fn get_video(state: State<'_, AppState>, id: i64) -> Result<Option<LibraryVideo>> {
    load_video(&state.shared.db(), &state.shared.thumbs_dir, id)
}

/// Fingerprint the given files (if needed) and return their library ids.
#[tauri::command]
pub async fn index_paths(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<i64>> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| ensure_indexed(&shared, Path::new(&normalize_path(p))))
            .collect::<Result<Vec<_>>>()
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

/// Generate missing thumbnails/metadata for videos shown outside a folder view.
#[tauri::command]
pub async fn ensure_media(state: State<'_, AppState>, video_ids: Vec<i64>) -> Result<()> {
    state.indexer.ensure_media(video_ids, true);
    Ok(())
}

#[tauri::command]
pub async fn set_watched(state: State<'_, AppState>, video_ids: Vec<i64>, watched: bool) -> Result<()> {
    let mut db = state.shared.db();
    let tx = db.transaction()?;
    for id in video_ids {
        tx.execute("UPDATE videos SET is_watched = ?1 WHERE id = ?2", params![watched, id])?;
    }
    tx.commit()?;
    Ok(())
}

/// Remove videos from the library database (along with their labels, history and thumbnails)
/// without touching any files on disk.
#[tauri::command]
pub async fn forget_videos(state: State<'_, AppState>, video_ids: Vec<i64>) -> Result<usize> {
    let db = state.shared.db();
    let thumbs_dir = &state.shared.thumbs_dir;
    let mut removed = 0;
    for id in video_ids {
        if forget_video(&db, thumbs_dir, id)? {
            removed += 1;
        }
    }
    Ok(removed)
}

// ---------- tags ----------

#[tauri::command]
pub async fn list_tags(state: State<'_, AppState>) -> Result<Vec<TagWithCount>> {
    let mut tags: Vec<TagWithCount> = {
        let db = state.shared.db();
        let thumbs_dir = &state.shared.thumbs_dir;
        let mut stmt = db.prepare(
            "SELECT t.id, t.name, t.color, COUNT(vt.video_id) FROM tags t
             LEFT JOIN video_tags vt ON vt.tag_id = t.id
             GROUP BY t.id ORDER BY t.name COLLATE NOCASE",
        )?;
        let mut tags: Vec<TagWithCount> = stmt
            .query_map([], |r| {
                Ok(TagWithCount {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    count: r.get(3)?,
                    people_count: 0,
                    thumbs: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;

        if !tags.is_empty() {
            let mut by_tag: std::collections::HashMap<i64, Vec<String>> = std::collections::HashMap::new();
            let mut tstmt = db.prepare(
                "SELECT vt.tag_id, v.fingerprint FROM video_tags vt
                 JOIN videos v ON v.id = vt.video_id
                 ORDER BY v.size DESC",
            )?;
            let rows = tstmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (tag_id, fp) = row?;
                let list = by_tag.entry(tag_id).or_default();
                if list.len() < 3 && !list.contains(&fp) && crate::library::thumb_path(thumbs_dir, &fp).exists() {
                    list.push(fp);
                }
            }
            for t in &mut tags {
                t.thumbs = by_tag.remove(&t.id).unwrap_or_default();
            }
        }
        tags
    };
    let people_counts = state.faces.tag_counts().unwrap_or_default();
    for t in &mut tags {
        t.people_count = *people_counts.get(&t.id).unwrap_or(&0);
    }
    Ok(tags)
}

#[tauri::command]
pub async fn create_tag(state: State<'_, AppState>, name: String, color: Option<String>) -> Result<Tag> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(Error::msg("Tag name can't be empty"));
    }
    let db = state.shared.db();
    if let Ok(tag) = db.query_row("SELECT id, name, color FROM tags WHERE name = ?", [&name], |r| {
        Ok(Tag { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? })
    }) {
        return Ok(tag);
    }
    let count: i64 = db.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))?;
    let color = color.unwrap_or_else(|| TAG_COLORS[count as usize % TAG_COLORS.len()].to_string());
    db.execute("INSERT INTO tags(name, color) VALUES (?1, ?2)", params![name, color])?;
    Ok(Tag { id: db.last_insert_rowid(), name, color })
}

#[tauri::command]
pub async fn update_tag(state: State<'_, AppState>, id: i64, name: Option<String>, color: Option<String>) -> Result<()> {
    let db = state.shared.db();
    if let Some(name) = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
        db.execute("UPDATE tags SET name = ?1 WHERE id = ?2", params![name, id])
            .map_err(|_| Error::msg(format!("A tag named \"{name}\" already exists")))?;
    }
    if let Some(color) = color {
        db.execute("UPDATE tags SET color = ?1 WHERE id = ?2", params![color, id])?;
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_tag(state: State<'_, AppState>, id: i64) -> Result<()> {
    {
        state.shared.db().execute("DELETE FROM tags WHERE id = ?", [id])?;
    }
    state.faces.remove_tag_everywhere(id)?;
    Ok(())
}

/// Move every video and person from `source` onto `target`, then delete `source`.
#[tauri::command]
pub async fn merge_tags(state: State<'_, AppState>, source: i64, target: i64) -> Result<()> {
    if source == target {
        return Ok(());
    }
    {
        let mut db = state.shared.db();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO video_tags(video_id, tag_id) SELECT video_id, ?2 FROM video_tags WHERE tag_id = ?1",
            params![source, target],
        )?;
        tx.execute("DELETE FROM tags WHERE id = ?", [source])?;
        tx.commit()?;
    }
    state.faces.merge_tag(source, target)?;
    Ok(())
}

#[tauri::command]
pub async fn add_tags(state: State<'_, AppState>, video_ids: Vec<i64>, tag_ids: Vec<i64>) -> Result<()> {
    let mut db = state.shared.db();
    let tx = db.transaction()?;
    for v in &video_ids {
        for t in &tag_ids {
            tx.execute("INSERT OR IGNORE INTO video_tags(video_id, tag_id) VALUES (?1, ?2)", params![v, t])?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub async fn remove_tags(state: State<'_, AppState>, video_ids: Vec<i64>, tag_ids: Vec<i64>) -> Result<()> {
    let mut db = state.shared.db();
    let tx = db.transaction()?;
    for v in &video_ids {
        for t in &tag_ids {
            tx.execute("DELETE FROM video_tags WHERE video_id = ?1 AND tag_id = ?2", params![v, t])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Collect and index every video directly inside each folder (or their whole subtrees when
/// `recursive`), deduplicating overlapping selections and duplicate copies, and queue background
/// thumbnail generation.
pub(crate) async fn index_folder_videos(
    state: &AppState,
    folders: Vec<String>,
    recursive: bool,
) -> Result<Vec<i64>> {
    let shared = state.shared.clone();
    let ids = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<i64>> {
        let mut files = Vec::new();
        for folder in &folders {
            collect_videos(&PathBuf::from(normalize_path(folder)), recursive, &mut files);
        }
        // Overlapping selections (a folder and its parent) and duplicate copies count once.
        let mut ids: Vec<i64> = files.iter().filter_map(|f| ensure_indexed(&shared, f).ok()).collect();
        ids.sort_unstable();
        ids.dedup();
        Ok(ids)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))??;
    // Videos tagged this way may never have been opened; make their thumbnails in the background.
    state.indexer.ensure_media(ids.clone(), false);
    Ok(ids)
}

/// Tag every video directly inside each folder (or their whole subtrees when `recursive`).
/// Returns how many distinct videos were tagged.
#[tauri::command]
pub async fn tag_folders(
    state: State<'_, AppState>,
    folders: Vec<String>,
    tag_ids: Vec<i64>,
    recursive: bool,
) -> Result<usize> {
    let ids = index_folder_videos(&state, folders, recursive).await?;
    let n = ids.len();
    add_tags(state, ids, tag_ids).await?;
    Ok(n)
}

fn collect_videos(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let Ok(t) = e.file_type() else { continue };
        if t.is_dir() && recursive && !is_hidden_dir(&e) {
            collect_videos(&e.path(), true, out);
        } else if t.is_file() && is_video(&e.file_name().to_string_lossy()) {
            out.push(e.path());
        }
    }
}

#[tauri::command]
pub async fn videos_by_tag(state: State<'_, AppState>, tag_id: i64) -> Result<Vec<LibraryVideo>> {
    load_videos(
        &state.shared.db(),
        &state.shared.thumbs_dir,
        "EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id AND vt.tag_id = ?)",
        &[&tag_id],
        "ORDER BY v.filename COLLATE NOCASE",
    )
}

// ---------- search ----------

#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<LibraryVideo>> {
    let c = query::compile(&query);
    let params: Vec<&dyn ToSql> = c.params.iter().map(|p| p as &dyn ToSql).collect();
    load_videos(
        &state.shared.db(),
        &state.shared.thumbs_dir,
        &c.where_sql,
        &params,
        "ORDER BY v.filename COLLATE NOCASE LIMIT 1000",
    )
}

// ---------- history ----------

#[tauri::command]
pub async fn get_home(state: State<'_, AppState>) -> Result<HomeData> {
    let db = state.shared.db();
    let thumbs = &state.shared.thumbs_dir;
    let watched_sql = "EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)";
    let order = "ORDER BY (SELECT MAX(COALESCE(h.ended_at, h.started_at)) FROM watch_history h \
                 WHERE h.video_id = v.id) DESC LIMIT 200";
    let recent = load_videos(&db, thumbs, watched_sql, &[], order)?;
    let threshold = crate::state::watched_threshold(&db);
    let continue_watching = recent
        .iter()
        .filter(|v| {
            !v.is_watched
                && v.last_position_s.is_some_and(|p| p > 10.0)
                && v.duration_s.map_or(true, |d| v.last_position_s.unwrap_or(0.0) / d < threshold)
        })
        .take(20)
        .cloned()
        .collect();
    // first_seen is RFC 3339 in UTC, so it compares correctly as text.
    let ago = |days: i64| (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    let recently_added = load_videos(&db, thumbs, "1", &[], &format!("ORDER BY v.first_seen DESC LIMIT {HOME_ROW}"))?;
    let added_this_week: i64 =
        db.query_row("SELECT COUNT(*) FROM videos WHERE first_seen >= ?", [ago(7)], |r| r.get(0))?;
    // Shuffled by the day, so the row stays put while you use the app and changes tomorrow.
    let rediscover = rediscover_videos(&db, thumbs, chrono::Utc::now().timestamp() / 86_400)?;
    Ok(HomeData { continue_watching, recent, recently_added, added_this_week, rediscover })
}

/// Files over a year old that were never played, in an order set by `seed`: the same seed
/// gives the same videos, a new one a different handful.
fn rediscover_videos(db: &rusqlite::Connection, thumbs: &Path, seed: i64) -> Result<Vec<LibraryVideo>> {
    // By the file's own date: Cinedex is newer than most of the library, so first_seen won't do.
    let year_ago = chrono::Utc::now().timestamp() - 365 * 86_400;
    // Ordering by id × m (mod a prime) is a different permutation for every multiplier m.
    const P: i64 = 4_294_967_291;
    let m = (seed.rem_euclid(P) as i128 * 2_654_435_761 % P as i128) as i64 + 1;
    load_videos(
        db,
        thumbs,
        "v.mtime < ? AND v.is_watched = 0 AND NOT EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)",
        &[&year_ago],
        &format!("ORDER BY (v.id * {m}) % {P} LIMIT {HOME_ROW}"),
    )
}

/// The Rediscover row reshuffled: a new handful for the refresh button.
#[tauri::command]
pub async fn shuffle_rediscover(state: State<'_, AppState>, seed: i64) -> Result<Vec<LibraryVideo>> {
    rediscover_videos(&state.shared.db(), &state.shared.thumbs_dir, seed)
}

#[tauri::command]
pub async fn remove_from_history(state: State<'_, AppState>, video_id: i64) -> Result<()> {
    state.shared.db().execute("DELETE FROM watch_history WHERE video_id = ?", [video_id])?;
    Ok(())
}

#[tauri::command]
pub async fn clear_history(state: State<'_, AppState>) -> Result<()> {
    state.shared.db().execute("DELETE FROM watch_history", [])?;
    Ok(())
}

// ---------- duplicates ----------

/// Videos with more than one identical copy on disk.
#[tauri::command]
pub async fn list_duplicates(state: State<'_, AppState>) -> Result<Vec<crate::duplicates::DuplicateGroup>> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || crate::duplicates::find(&shared.db(), &shared.thumbs_dir))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// File in the thumbnail cache, served like a thumbnail.
    pub name: String,
    /// Where in the video it was taken, in seconds.
    pub at_s: f64,
}

/// Preview frames spread through a video, made with ffmpeg the first time they're asked for.
#[tauri::command]
pub async fn preview_frames(state: State<'_, AppState>, id: i64) -> Result<Vec<Frame>> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (video, ffmpeg) = {
            let db = shared.db();
            (load_video(&db, &shared.thumbs_dir, id)?, crate::tools::resolve(&db, crate::tools::Tool::Ffmpeg))
        };
        let video = video.ok_or_else(|| Error::msg("Video not found in library"))?;
        let duration = video.duration_s.filter(|d| *d > 0.0).ok_or_else(|| Error::msg("Length not known yet"))?;
        let n = crate::library::FRAME_COUNT;
        let frames: Vec<Frame> = (0..n)
            .map(|i| Frame {
                name: crate::library::frame_name(&video.fingerprint, i),
                at_s: duration * (i + 1) as f64 / (n + 1) as f64,
            })
            .collect();
        let missing: Vec<&Frame> = frames.iter().filter(|f| !shared.thumbs_dir.join(&f.name).exists()).collect();
        if !missing.is_empty() {
            let path = video.path.filter(|_| video.online).ok_or_else(|| Error::msg("The video's drive isn't connected"))?;
            let ffmpeg = ffmpeg.ok_or_else(|| Error::msg("ffmpeg wasn't found"))?;
            // All at once: each grab is mostly decoding, so in parallel they finish in about the time of one.
            std::thread::scope(|scope| {
                let jobs: Vec<_> = missing
                    .iter()
                    .map(|f| {
                        let (ffmpeg, path, out) = (&ffmpeg, Path::new(&path), shared.thumbs_dir.join(&f.name));
                        scope.spawn(move || crate::media::frame(ffmpeg, path, f.at_s, 320, &out))
                    })
                    .collect();
                jobs.into_iter().try_for_each(|j| j.join().map_err(|_| Error::msg("frame grab panicked"))?)
            })?;
        }
        Ok(frames)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

/// Load this subtitle file whenever the video is played.
#[tauri::command]
pub async fn link_subtitle(state: State<'_, AppState>, video_id: i64, path: String) -> Result<()> {
    crate::sublinks::link(&state.shared.db(), video_id, &normalize_path(&path))
}

#[tauri::command]
pub async fn unlink_subtitle(state: State<'_, AppState>, video_id: i64) -> Result<()> {
    crate::sublinks::unlink(&state.shared.db(), video_id)
}

/// Everything the detail panel shows about one video.
#[tauri::command]
pub async fn video_details(state: State<'_, AppState>, id: i64) -> Result<Option<crate::details::VideoDetails>> {
    let (shared, visual) = (state.shared.clone(), state.visual.clone());
    tauri::async_runtime::spawn_blocking(move || crate::details::load(&shared.db(), &shared.thumbs_dir, id, Some(&visual)))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

/// Different videos that are probably the same one (other resolution, renamed, re-encoded, or visually identical frames).
#[tauri::command]
pub async fn list_similar(state: State<'_, AppState>) -> Result<Vec<crate::similar::SimilarGroup>> {
    let (shared, visual) = (state.shared.clone(), state.visual.clone());
    // Trigger incremental background frame comparison for any newly indexed videos without blocking.
    if visual.status().indexed > 1 {
        visual.scan_duplicates(shared.clone(), false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let visual_pairs = visual.duplicate_pairs().unwrap_or_default();
        crate::similar::find(&shared.db(), &shared.thumbs_dir, &visual_pairs)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

/// "Not duplicates": these videos stop being suggested as the same.
#[tauri::command]
pub async fn dismiss_similar(state: State<'_, AppState>, ids: Vec<i64>) -> Result<()> {
    crate::similar::dismiss(&state.shared.db(), &ids)
}

/// Move labels, history and the watched mark from `others` onto `keep`, before recycling them.
#[tauri::command]
pub async fn merge_videos(state: State<'_, AppState>, keep: i64, others: Vec<i64>) -> Result<()> {
    crate::similar::merge_into(&state.shared.db(), keep, &others)
}

// ---------- stats ----------

#[tauri::command]
pub async fn watch_stats(state: State<'_, AppState>) -> Result<crate::stats::Stats> {
    crate::stats::compute(&state.shared.db(), &state.shared.thumbs_dir, chrono::Local::now())
}
