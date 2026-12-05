//! Background workers:
//! - an interactive indexer for the folder on screen,
//! - a scanner that walks whole folder trees (favorites, or on request),
//! - a media worker that probes metadata and makes thumbnails, serving the
//!   on-screen folder before the scanner's backlog.
use crate::library::{cached_id, ensure_indexed, file_mtime, is_open_for_write, normalize_path, thumb_path};
use crate::media;
use crate::srt::is_video;
use crate::state::Shared;
use crate::tools::{resolve, Tool};
use rusqlite::params;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

struct MediaJob {
    id: i64,
    fingerprint: String,
    path: PathBuf,
    /// Background jobs don't notify the UI per item; the scan's end does.
    notify: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderIndexed {
    pub folder: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaUpdated {
    pub video_id: i64,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanStatus {
    pub active: bool,
    pub root: Option<String>,
    pub current_folder: Option<String>,
    pub folders_scanned: usize,
    pub videos_found: usize,
    pub new_videos: usize,
    /// Roots still waiting after the current one.
    pub queued: usize,
}

/// Work for the interactive indexer thread.
enum Request {
    /// Index the folder on screen.
    Folder(PathBuf),
    /// Fill in missing metadata/thumbnails for specific videos; `now` = on screen.
    Media { ids: Vec<i64>, now: bool },
    /// Index specific files (fingerprinting if needed) and make their thumbnails now,
    /// e.g. the preview video of each folder tile on screen.
    Files(Vec<PathBuf>),
}

/// Handle kept in app state for sending work to the background threads.
pub struct Indexer {
    requests: Sender<Request>,
    scans: Sender<PathBuf>,
    pending_scans: Arc<Mutex<Vec<PathBuf>>>,
    status: Arc<Mutex<ScanStatus>>,
}

impl Indexer {
    /// Index the folder the user is looking at (non-recursive, high priority).
    pub fn index_folder(&self, folder: PathBuf) {
        let _ = self.requests.send(Request::Folder(folder));
    }

    /// Generate missing thumbnails/metadata for these videos, e.g. ones shown on a label page
    /// whose folder was never opened. `now` puts them ahead of the scan backlog.
    pub fn ensure_file_media(&self, files: Vec<PathBuf>) {
        if !files.is_empty() {
            let _ = self.requests.send(Request::Files(files));
        }
    }

    pub fn ensure_media(&self, ids: Vec<i64>, now: bool) {
        if !ids.is_empty() {
            let _ = self.requests.send(Request::Media { ids, now });
        }
    }

    /// Queue a recursive background scan, unless that tree is already queued.
    pub fn scan(&self, root: PathBuf) {
        let mut pending = self.pending_scans.lock().unwrap_or_else(|p| p.into_inner());
        if pending.iter().any(|p| p == &root) {
            return;
        }
        pending.push(root.clone());
        let _ = self.scans.send(root);
    }

    pub fn status(&self) -> ScanStatus {
        self.status.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

/// State shared by the indexer and scanner threads.
struct Ctx<R: Runtime> {
    shared: Arc<Shared>,
    app: AppHandle<R>,
    media_now: Sender<MediaJob>,
    media_later: Sender<MediaJob>,
    /// Videos already handed to the media worker this session (including failures),
    /// so revisiting a folder doesn't requeue broken files forever. Kept per priority,
    /// so opening a folder can jump its videos ahead of a scan's backlog.
    queued_now: Mutex<HashSet<i64>>,
    queued_later: Mutex<HashSet<i64>>,
}

pub fn spawn<R: Runtime>(shared: Arc<Shared>, app: AppHandle<R>) -> Indexer {
    let (requests_tx, requests_rx) = channel::<Request>();
    let (scans_tx, scans_rx) = channel::<PathBuf>();
    let (now_tx, now_rx) = channel::<MediaJob>();
    let (later_tx, later_rx) = channel::<MediaJob>();
    let pending_scans = Arc::new(Mutex::new(Vec::new()));
    let status = Arc::new(Mutex::new(ScanStatus::default()));

    let ctx = Arc::new(Ctx {
        shared: shared.clone(),
        app: app.clone(),
        media_now: now_tx,
        media_later: later_tx,
        queued_now: Mutex::new(HashSet::new()),
        queued_later: Mutex::new(HashSet::new()),
    });

    {
        let ctx = ctx.clone();
        thread::Builder::new()
            .name("indexer".into())
            .spawn(move || request_loop(&ctx, requests_rx))
            .expect("spawn indexer");
    }
    {
        let (pending, status) = (pending_scans.clone(), status.clone());
        thread::Builder::new()
            .name("scanner".into())
            .spawn(move || scan_loop(&ctx, scans_rx, &pending, &status))
            .expect("spawn scanner");
    }
    thread::Builder::new()
        .name("media".into())
        .spawn(move || media_loop(shared, app, now_rx, later_rx))
        .expect("spawn media worker");

    Indexer { requests: requests_tx, scans: scans_tx, pending_scans, status }
}

fn request_loop<R: Runtime>(ctx: &Ctx<R>, rx: Receiver<Request>) {
    while let Ok(first) = rx.recv() {
        // Collapse bursts of requests (e.g. rapid navigation) into unique folders.
        let mut folders: Vec<PathBuf> = Vec::new();
        for req in std::iter::once(first).chain(rx.try_iter()) {
            match req {
                Request::Folder(f) if !folders.contains(&f) => folders.push(f),
                Request::Folder(_) => {}
                Request::Files(files) => {
                    for path in files {
                        if is_open_for_write(&path) || std::fs::metadata(&path).map_or(true, |m| m.len() == 0) {
                            continue;
                        }
                        if let Ok(id) = ensure_indexed(&ctx.shared, &path) {
                            queue_media(ctx, id, path, true);
                        }
                    }
                }
                Request::Media { ids, now } => {
                    for id in ids {
                        let path: Option<String> = ctx
                            .shared
                            .db()
                            .query_row("SELECT last_known_path FROM videos WHERE id = ?", [id], |r| r.get(0))
                            .ok()
                            .flatten();
                        if let Some(path) = path.map(PathBuf::from).filter(|p| p.is_file()) {
                            queue_media(ctx, id, path, now);
                        }
                    }
                }
            }
        }
        for folder in folders {
            let (_, fresh) = index_folder(ctx, &folder, true);
            // Only announce real changes; listing a folder re-requests indexing,
            // so emitting unconditionally would refresh the view in a loop.
            if fresh > 0 {
                let _ = ctx.app.emit("folder-indexed", FolderIndexed { folder: folder.to_string_lossy().to_string() });
            }
        }
    }
}

/// Fingerprint every video directly inside `folder` and queue missing metadata/thumbnails.
/// Returns (videos seen, videos newly hashed).
fn index_folder<R: Runtime>(ctx: &Ctx<R>, folder: &Path, interactive: bool) -> (usize, usize) {
    let Ok(entries) = std::fs::read_dir(folder) else { return (0, 0) };
    let files: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| is_video(&n.to_string_lossy())))
        .collect();

    let mut ids = Vec::new();
    let mut fresh = 0;
    for path in &files {
        let Ok(meta) = std::fs::metadata(path) else { continue };
        if meta.len() == 0 || is_open_for_write(path) {
            continue;
        }
        let path_str = normalize_path(&path.to_string_lossy());
        let cached = cached_id(&ctx.shared.db(), &path_str, meta.len() as i64, file_mtime(&meta))
            .ok()
            .flatten();
        let id = match cached {
            Some(id) => Some(id),
            None => ensure_indexed(&ctx.shared, path).ok().inspect(|_| fresh += 1),
        };
        if let Some(id) = id {
            ids.push((id, path.clone()));
        }
    }

    for (id, path) in ids {
        queue_media(ctx, id, path, interactive);
    }
    (files.len(), fresh)
}

/// Hand a video to the media worker if its metadata or thumbnail is missing.
/// Each video is queued at most once per priority per session, so failures aren't retried forever.
fn queue_media<R: Runtime>(ctx: &Ctx<R>, id: i64, path: PathBuf, interactive: bool) {
    let queued = if interactive { &ctx.queued_now } else { &ctx.queued_later };
    if queued.lock().unwrap_or_else(|p| p.into_inner()).contains(&id) {
        return;
    }
    let row = ctx.shared.db().query_row(
        "SELECT fingerprint, duration_s IS NULL FROM videos WHERE id = ?",
        [id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
    );
    let Ok((fingerprint, needs_probe)) = row else { return };
    if needs_probe || !thumb_path(&ctx.shared.thumbs_dir, &fingerprint).exists() {
        queued.lock().unwrap_or_else(|p| p.into_inner()).insert(id);
        let job = MediaJob { id, fingerprint, path, notify: interactive };
        let _ = if interactive { ctx.media_now.send(job) } else { ctx.media_later.send(job) };
    }
}

/// Hidden/system folders and junctions, which scans and recursive tagging don't enter.
pub fn is_hidden_dir(entry: &std::fs::DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy().to_string();
    if name.starts_with('.') || name.starts_with('$') || name == "System Volume Information" {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        const REPARSE_POINT: u32 = 0x400; // junctions/symlinks: avoid cycles
        if let Ok(meta) = entry.metadata() {
            return meta.file_attributes() & (HIDDEN | SYSTEM | REPARSE_POINT) != 0;
        }
    }
    false
}

fn scan_loop<R: Runtime>(ctx: &Ctx<R>, rx: Receiver<PathBuf>, pending: &Mutex<Vec<PathBuf>>, status: &Mutex<ScanStatus>) {
    let publish = |s: &ScanStatus| {
        *status.lock().unwrap_or_else(|p| p.into_inner()) = s.clone();
        let _ = ctx.app.emit("scan-status", s.clone());
    };
    while let Ok(root) = rx.recv() {
        let queued = pending.lock().unwrap_or_else(|p| p.into_inner()).len().saturating_sub(1);
        let mut s = ScanStatus {
            active: true,
            root: Some(root.to_string_lossy().to_string()),
            queued,
            ..Default::default()
        };
        publish(&s);

        let mut last_emit = Instant::now();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            let (seen, fresh) = index_folder(ctx, &dir, false);
            s.folders_scanned += 1;
            s.videos_found += seen;
            s.new_videos += fresh;
            s.current_folder = Some(dir.to_string_lossy().to_string());
            if let Ok(entries) = std::fs::read_dir(&dir) {
                let mut subdirs: Vec<PathBuf> = entries
                    .flatten()
                    .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !is_hidden_dir(e))
                    .map(|e| e.path())
                    .collect();
                subdirs.sort();
                subdirs.reverse(); // pop in name order
                stack.extend(subdirs);
            }
            if last_emit.elapsed() >= Duration::from_millis(500) {
                last_emit = Instant::now();
                publish(&s);
            }
        }

        let mut pending = pending.lock().unwrap_or_else(|p| p.into_inner());
        pending.retain(|p| p != &root);
        s.queued = pending.len();
        s.active = !pending.is_empty();
        drop(pending);
        s.current_folder = None;
        publish(&s);
    }
}

fn media_loop<R: Runtime>(shared: Arc<Shared>, app: AppHandle<R>, now: Receiver<MediaJob>, later: Receiver<MediaJob>) {
    loop {
        // On-screen work first; fall back to the scan backlog when idle.
        let job = match now.try_recv() {
            Ok(job) => job,
            Err(_) => match later.try_recv() {
                Ok(job) => job,
                Err(_) => match now.recv_timeout(Duration::from_millis(250)) {
                    Ok(job) => job,
                    Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => return,
                },
            },
        };
        process_media(&shared, &job);
        if job.notify {
            let _ = app.emit("media-updated", MediaUpdated { video_id: job.id });
        }
    }
}

/// Fill in whatever is still missing when the job runs; the same video may be queued
/// at both priorities, and the second job then does nothing.
fn process_media(shared: &Shared, job: &MediaJob) {
    let (ffprobe, ffmpeg) = {
        let db = shared.db();
        (resolve(&db, Tool::Ffprobe), resolve(&db, Tool::Ffmpeg))
    };
    let mut duration: Option<f64> = shared
        .db()
        .query_row("SELECT duration_s FROM videos WHERE id = ?", [job.id], |r| r.get(0))
        .ok()
        .flatten();
    if duration.is_none() {
        if let Some(ffprobe) = &ffprobe {
            if let Ok(p) = media::probe(ffprobe, &job.path) {
                duration = p.duration_s;
                let _ = shared.db().execute(
                    "UPDATE videos SET duration_s = ?1, width = ?2, height = ?3, codec = ?4 WHERE id = ?5",
                    params![p.duration_s, p.width, p.height, p.codec, job.id],
                );
            }
        }
    }
    let thumb = thumb_path(&shared.thumbs_dir, &job.fingerprint);
    if let (Some(ffmpeg), false) = (&ffmpeg, thumb.exists()) {
        let _ = media::thumbnail(ffmpeg, &job.path, duration, &thumb);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn scan_indexes_nested_folders_and_skips_hidden_ones() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        write(&r.join("a.mkv"), b"one");
        write(&r.join("notes.txt"), b"not a video");
        write(&r.join("Season 1/e01.mp4"), b"two");
        write(&r.join("Season 1/Extras/deep.avi"), b"three");
        write(&r.join(".hidden/secret.mkv"), b"four");
        write(&r.join("dupe/copy.mkv"), b"one"); // same content as a.mkv

        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        let app = tauri::test::mock_app();
        let indexer = spawn(shared.clone(), app.handle().clone());

        indexer.scan(r.to_path_buf());
        indexer.scan(r.to_path_buf()); // duplicate request is ignored while queued
        let deadline = Instant::now() + Duration::from_secs(10);
        let status = loop {
            let s = indexer.status();
            if s.root.is_some() && !s.active {
                break s;
            }
            assert!(Instant::now() < deadline, "scan did not finish");
            thread::sleep(Duration::from_millis(20));
        };

        assert_eq!(status.videos_found, 4, "hidden folder skipped, non-videos ignored");
        assert_eq!(status.folders_scanned, 4);
        let count = |sql: &str| -> i64 { shared.db().query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM videos"), 3, "identical copies share one video");
        assert_eq!(count("SELECT COUNT(*) FROM video_files"), 4);
    }
}
