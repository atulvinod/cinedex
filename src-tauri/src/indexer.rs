//! Background workers: fingerprint folder contents, then probe metadata and make thumbnails.
use crate::library::{ensure_indexed, thumb_path};
use crate::media;
use crate::srt::is_video;
use crate::state::Shared;
use crate::tools::{resolve, Tool};
use rusqlite::params;
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::thread;
use tauri::{AppHandle, Emitter};

pub enum IndexJob {
    Folder(PathBuf),
}

struct MediaJob {
    id: i64,
    fingerprint: String,
    path: PathBuf,
    needs_probe: bool,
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

pub fn spawn(shared: Arc<Shared>, app: AppHandle) -> Sender<IndexJob> {
    let (tx, rx) = channel::<IndexJob>();
    let (media_tx, media_rx) = channel::<MediaJob>();
    {
        let shared = shared.clone();
        let app = app.clone();
        thread::Builder::new()
            .name("indexer".into())
            .spawn(move || index_loop(shared, app, rx, media_tx))
            .expect("spawn indexer");
    }
    thread::Builder::new()
        .name("media".into())
        .spawn(move || media_loop(shared, app, media_rx))
        .expect("spawn media worker");
    tx
}

fn index_loop(shared: Arc<Shared>, app: AppHandle, rx: Receiver<IndexJob>, media_tx: Sender<MediaJob>) {
    // Videos already handed to the media worker this session (including failures),
    // so revisiting a folder doesn't requeue broken files forever.
    let mut queued: HashSet<i64> = HashSet::new();
    while let Ok(first) = rx.recv() {
        // Collapse bursts of requests (e.g. rapid navigation) into unique folders.
        let mut folders: Vec<PathBuf> = Vec::new();
        for IndexJob::Folder(f) in std::iter::once(first).chain(rx.try_iter()) {
            if !folders.contains(&f) {
                folders.push(f);
            }
        }
        for folder in folders {
            index_folder(&shared, &app, &folder, &media_tx, &mut queued);
        }
    }
}

fn index_folder(
    shared: &Shared,
    app: &AppHandle,
    folder: &PathBuf,
    media_tx: &Sender<MediaJob>,
    queued: &mut HashSet<i64>,
) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let files: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| is_video(&n.to_string_lossy())))
        .collect();

    let mut ids = Vec::new();
    for path in &files {
        if let Ok(id) = ensure_indexed(shared, path) {
            ids.push((id, path.clone()));
        }
    }
    let _ = app.emit("folder-indexed", FolderIndexed { folder: folder.to_string_lossy().to_string() });

    for (id, path) in ids {
        if queued.contains(&id) {
            continue;
        }
        let row = shared.db().query_row(
            "SELECT fingerprint, duration_s IS NULL FROM videos WHERE id = ?",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        );
        let Ok((fingerprint, needs_probe)) = row else { continue };
        if needs_probe || !thumb_path(&shared.thumbs_dir, &fingerprint).exists() {
            queued.insert(id);
            let _ = media_tx.send(MediaJob { id, fingerprint, path, needs_probe });
        }
    }
}

fn media_loop(shared: Arc<Shared>, app: AppHandle, rx: Receiver<MediaJob>) {
    while let Ok(job) = rx.recv() {
        let (ffprobe, ffmpeg) = {
            let db = shared.db();
            (resolve(&db, Tool::Ffprobe), resolve(&db, Tool::Ffmpeg))
        };
        let mut duration = None;
        if job.needs_probe {
            if let Some(ffprobe) = &ffprobe {
                if let Ok(p) = media::probe(ffprobe, &job.path) {
                    duration = p.duration_s;
                    let _ = shared.db().execute(
                        "UPDATE videos SET duration_s = ?1, width = ?2, height = ?3, codec = ?4 WHERE id = ?5",
                        params![p.duration_s, p.width, p.height, p.codec, job.id],
                    );
                }
            }
        } else {
            duration = shared
                .db()
                .query_row("SELECT duration_s FROM videos WHERE id = ?", [job.id], |r| r.get(0))
                .ok()
                .flatten();
        }
        let thumb = thumb_path(&shared.thumbs_dir, &job.fingerprint);
        if let (Some(ffmpeg), false) = (&ffmpeg, thumb.exists()) {
            let _ = media::thumbnail(ffmpeg, &job.path, duration, &thumb);
        }
        let _ = app.emit("media-updated", MediaUpdated { video_id: job.id });
    }
}
