//! Visual search: frames from every video turned into CLIP vectors, so the library can be searched
//! by what's on screen ("a beach at sunset") and videos can find others that look like them.
//!
//! Everything lives in `<app data>/visual/`: the model files (downloaded once, on request) and
//! `visual.db` with the vectors. That's kept out of the library database so backups stay small.
//! Vectors are keyed by fingerprint, like thumbnails, so they follow a video wherever it moves.
//!
//! Two background threads do the indexing: one grabs frames with ffmpeg (reading the disk), the
//! other runs the model on them, so each overlaps the other.
use crate::clip;
use crate::download::{self, ModelFile};
use crate::error::{Error, Result};
use crate::library::{load_videos, LibraryVideo};
use crate::state::{get_setting, set_setting, Shared};
use crate::tools::{resolve, Tool};
use rusqlite::{params, Connection, ToSql};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Frames taken from each video, evenly spread through it.
pub const FRAMES_PER_VIDEO: usize = 8;
/// Videos returned per search.
const RESULTS: usize = 60;
const SETTING: &str = "visual_index";

/// The model files, pinned to one revision of the Hugging Face repo.
const REPO: &str = "https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/342fdf2f67aded64d138ff074745fb4a5d2bba5f";
const FILES: [ModelFile; 4] = [
    ModelFile {
        name: "vocab.json",
        remote: "vocab.json",
        size: 862_328,
        sha256: "5047b556ce86ccaf6aa22b3ffccfc52d391ea4accdab9c2f2407da5b742d4363",
    },
    ModelFile {
        name: "merges.txt",
        remote: "merges.txt",
        size: 524_619,
        sha256: "9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a",
    },
    ModelFile {
        name: "text_model.onnx",
        remote: "onnx/text_model.onnx",
        size: 254_058_553,
        sha256: "19f40c7988af119fc50dabfe8015da8595c0372000e2c1f1a6289e35930577aa",
    },
    ModelFile {
        name: "vision_model.onnx",
        remote: "onnx/vision_model.onnx",
        size: 345_060_583,
        sha256: "b5170b47c0ecc667c9af5b42ed460c341377706d1466d177798c65fe49ea1e6b",
    },
];

/// Minimum frame-aligned cosine similarity for two videos to count as visual duplicates.
const VISUAL_DUP_THRESHOLD: f32 = 0.94;
/// Fast mean-vector pre-filter before running per-frame alignment.
const VISUAL_MEAN_PREFILTER: f32 = 0.80;
/// At least this many frames must be indexed in a video to judge visual duplication.
const MIN_DUP_FRAMES: usize = 4;
/// Visual duplicates must have durations within 20% of each other (when duration is known).
const DUP_DURATION_RATIO: f64 = 0.80;

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Order-preserving frame similarity between two videos' frame vectors `[(idx, Vec<f32>)]`.
/// Allows a +/-2 frame index shift (for trimmed intros/outros) and drops the single worst
/// frame when there are >2 frames (so a studio bumper at the start/end of one copy doesn't
/// hide a match). Returns the minimum of the two directional averages.
fn aligned_similarity(a: &[(u8, Vec<f32>)], b: &[(u8, Vec<f32>)]) -> f32 {
    let dir = |src: &[(u8, Vec<f32>)], dst: &[(u8, Vec<f32>)]| -> f32 {
        let scores: Vec<f32> = src
            .iter()
            .map(|(ia, va)| {
                dst.iter()
                    .filter(|(ib, _)| ia.abs_diff(*ib) <= 2)
                    .map(|(_, vb)| dot(va, vb))
                    .fold(f32::MIN, f32::max)
            })
            .collect();
        if scores.iter().any(|s| *s == f32::MIN) {
            return 0.0;
        }
        let mut scores = scores;
        scores.sort_by(|x, y| y.total_cmp(x));
        if scores.len() > 2 {
            scores.pop();
        }
        scores.iter().sum::<f32>() / scores.len() as f32
    };
    dir(a, b).min(dir(b, a))
}

/// File name of indexed frame `i`, beside the thumbnail: `<fingerprint>-v<i>.jpg`.
pub fn frame_name(fingerprint: &str, i: usize) -> String {
    format!("{fingerprint}-v{i}.jpg")
}

/// Running state of a background AI indexer (visual search or people).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum IndexState {
    #[default]
    Stopped,
    Paused,
    Running,
}

impl IndexState {
    pub fn from_setting(val: Option<&str>) -> Self {
        match val {
            Some("on") => Self::Running,
            Some("paused") => Self::Paused,
            _ => Self::Stopped,
        }
    }

    pub fn as_setting(self) -> &'static str {
        match self {
            Self::Running => "on",
            Self::Paused => "paused",
            Self::Stopped => "off",
        }
    }
}

/// Unindexed videos skipped during the current indexing pass, grouped by why they couldn't be opened.
#[derive(Default)]
pub struct Skipped {
    /// Videos whose known paths are on drives that aren't currently connected.
    pub offline: HashSet<String>,
    /// Videos whose files don't exist on connected drives (deleted/moved outside Cinedex) or have no path.
    pub missing: HashSet<String>,
}

impl Skipped {
    pub fn clear(&mut self) {
        self.offline.clear();
        self.missing.clear();
    }

    pub fn contains(&self, fp: &str) -> bool {
        self.offline.contains(fp) || self.missing.contains(fp)
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualStatus {
    /// "missing", "downloading" or "ready".
    pub model: &'static str,
    pub downloaded: u64,
    pub download_total: u64,
    /// Indexing is switched on (true when `state == Running`).
    pub enabled: bool,
    /// "stopped", "paused" or "running".
    pub state: IndexState,
    /// A video is being indexed right now.
    pub working: bool,
    /// Library videos with frames in the index, out of `total` with a known length.
    pub indexed: usize,
    pub total: usize,
    /// Unindexed videos whose known paths are on drives that aren't connected.
    pub offline: usize,
    /// Unindexed videos whose files don't exist on connected drives (or have no recorded path).
    pub missing: usize,
    /// Unindexed videos that couldn't be read or processed in this session.
    pub failed: usize,
    pub current: Option<String>,
    /// Recent average, for a time estimate.
    pub seconds_per_video: Option<f64>,
    /// Whether the model runs on the graphics card; unknown until it first loads.
    pub gpu: Option<bool>,
    /// Which graphics card, when on one.
    pub gpu_name: Option<String>,
    pub error: Option<String>,
    /// Background visual-duplicate comparison status.
    pub dup_scanning: bool,
    pub dup_done: usize,
    pub dup_total: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualHit {
    pub video: LibraryVideo,
    /// The best-matching frame (`thumb://` name) and where it is in the video.
    pub frame: String,
    pub at_s: f64,
    pub score: f32,
}

/// Every indexed frame, in memory for searching: one row of `clip::DIM` floats per frame.
struct Index {
    fingerprints: Vec<String>,
    /// Per frame: position in `fingerprints`, frame number and time.
    frames: Vec<(u32, u8, f32)>,
    vectors: Vec<f32>,
    by_fp: HashMap<String, u32>,
}

impl Index {
    fn add(&mut self, fp: &str, idx: u8, at_s: f32, v: &[f32]) {
        let n = self.fingerprints.len() as u32;
        let slot = *self.by_fp.entry(fp.to_string()).or_insert_with(|| {
            self.fingerprints.push(fp.to_string());
            n
        });
        self.frames.push((slot, idx, at_s));
        self.vectors.extend_from_slice(v);
    }
}

struct FrameJob {
    fingerprint: String,
    name: String,
    frames: Vec<(usize, f64, Vec<u8>)>,
    started: Instant,
}

pub struct Visual {
    dir: PathBuf,
    db: Mutex<Connection>,
    status: Mutex<VisualStatus>,
    /// Fingerprints with frames in the index.
    indexed: Mutex<HashSet<String>>,
    /// Fingerprints handed to `embed_loop` and not finished yet.
    in_flight: Mutex<HashSet<String>>,
    /// Fingerprints whose frame extraction or embedding failed in this session.
    failed: Mutex<HashSet<String>>,
    index: Mutex<Option<Index>>,
    text: Mutex<Option<clip::Text>>,
    wake: Mutex<Sender<()>>,
    frame_working: AtomicBool,
    unload_model: AtomicBool,
    cancel_download: AtomicBool,
    dup_running: AtomicBool,
    emit: Box<dyn Fn(&VisualStatus) + Send + Sync>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn to_bytes(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn from_bytes(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn open_db(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS frames (
             fingerprint TEXT NOT NULL,
             idx         INTEGER NOT NULL,
             at_s        REAL NOT NULL,
             embedding   BLOB NOT NULL,
             PRIMARY KEY (fingerprint, idx)
         );
         CREATE TABLE IF NOT EXISTS dup_scanned (
             fingerprint TEXT PRIMARY KEY
         );
         CREATE TABLE IF NOT EXISTS visual_duplicates (
             fp_a  TEXT NOT NULL,
             fp_b  TEXT NOT NULL,
             score REAL NOT NULL,
             PRIMARY KEY (fp_a, fp_b)
         );",
    )?;
    Ok(conn)
}

/// The next library video to work on, newest first: its fingerprint, file name, length and a path
/// that's reachable now. Skips videos `done` says are finished (or failed), and classifies
/// unreachable ones into `skipped.offline` (drive isn't connected) or `skipped.missing` (file is
/// gone on a connected drive or has no recorded path).
pub fn next_video(
    shared: &Shared,
    done: impl Fn(&str) -> bool,
    skipped: &mut Skipped,
) -> Option<(String, String, f64, PathBuf)> {
    next_video_with(shared, done, skipped, |letter| Path::new(&format!("{letter}\\")).exists(), |p| p.is_file())
}

pub fn next_video_with(
    shared: &Shared,
    done: impl Fn(&str) -> bool,
    skipped: &mut Skipped,
    drive_connected: impl Fn(&str) -> bool,
    is_file: impl Fn(&Path) -> bool,
) -> Option<(String, String, f64, PathBuf)> {
    let candidates: Vec<(i64, String, String, f64, Option<String>)> = {
        let db = shared.db();
        let mut stmt = db
            .prepare("SELECT id, fingerprint, filename, duration_s, last_known_path FROM videos WHERE duration_s > 0 ORDER BY id DESC")
            .ok()?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .and_then(|r| r.collect::<rusqlite::Result<Vec<_>>>());
        rows.ok()?
    };
    let mut connected_cache: HashMap<String, bool> = HashMap::new();
    for (id, fp, name, duration, last) in candidates {
        if done(&fp) || skipped.contains(&fp) {
            continue;
        }
        let mut paths: Vec<String> = last.into_iter().collect();
        if let Ok(mut stmt) = shared.db().prepare("SELECT path FROM video_files WHERE video_id = ?") {
            if let Ok(rows) = stmt.query_map([id], |r| r.get::<_, String>(0)) {
                paths.extend(rows.flatten());
            }
        }
        if let Some(path) = paths.iter().map(PathBuf::from).find(|p| is_file(p)) {
            return Some((fp, name, duration, path));
        }
        let on_offline_drive = paths.iter().any(|p| {
            crate::drives::letter_of(p)
                .is_some_and(|letter| !*connected_cache.entry(letter.clone()).or_insert_with(|| drive_connected(&letter)))
        });
        if on_offline_drive {
            skipped.offline.insert(fp);
        } else {
            skipped.missing.insert(fp);
        }
    }
    None
}

impl Visual {
    /// Open the index and start the background workers (idle until the model is there and
    /// indexing is switched on).
    pub fn start(data_dir: &Path, shared: Arc<Shared>, emit: Box<dyn Fn(&VisualStatus) + Send + Sync>) -> Result<Arc<Self>> {
        let dir = data_dir.join("visual");
        std::fs::create_dir_all(&dir)?;
        let db = open_db(&dir.join("visual.db"))?;
        let indexed: HashSet<String> = {
            let mut stmt = db.prepare("SELECT DISTINCT fingerprint FROM frames")?;
            let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let state = IndexState::from_setting(get_setting(&shared.db(), SETTING).as_deref());
        let enabled = state == IndexState::Running;
        let (wake_tx, wake_rx) = channel();
        let visual = Arc::new(Self {
            dir,
            db: Mutex::new(db),
            status: Mutex::new(VisualStatus { enabled, state, ..Default::default() }),
            indexed: Mutex::new(indexed),
            in_flight: Mutex::new(HashSet::new()),
            failed: Mutex::new(HashSet::new()),
            index: Mutex::new(None),
            text: Mutex::new(None),
            wake: Mutex::new(wake_tx),
            frame_working: AtomicBool::new(false),
            unload_model: AtomicBool::new(false),
            cancel_download: AtomicBool::new(false),
            dup_running: AtomicBool::new(false),
            emit,
        });
        {
            let mut s = lock(&visual.status);
            s.model = if visual.model_present() { "ready" } else { "missing" };
        }
        visual.recount(&shared);

        let (jobs_tx, jobs_rx) = sync_channel::<FrameJob>(1);
        {
            let (visual, shared) = (visual.clone(), shared.clone());
            std::thread::Builder::new()
                .name("visual-frames".into())
                .spawn(move || visual.frame_loop(&shared, wake_rx, jobs_tx))
                .expect("spawn visual frames");
        }
        {
            let (visual, shared) = (visual.clone(), shared);
            std::thread::Builder::new()
                .name("visual-embed".into())
                .spawn(move || visual.embed_loop(&shared, jobs_rx))
                .expect("spawn visual embed");
        }
        Ok(visual)
    }

    fn model_present(&self) -> bool {
        download::present(&self.dir, &FILES)
    }

    pub fn status(&self) -> VisualStatus {
        lock(&self.status).clone()
    }

    fn update(&self, f: impl FnOnce(&mut VisualStatus)) {
        let s = {
            let mut s = lock(&self.status);
            f(&mut s);
            s.clone()
        };
        (self.emit)(&s);
    }

    /// Look for work now (e.g. after a scan found new videos) instead of at the next check.
    pub fn wake(&self) {
        self.poke();
    }

    fn poke(&self) {
        let _ = lock(&self.wake).send(());
    }

    /// Library videos with a known length, and how many of them are indexed.
    fn recount(&self, shared: &Shared) {
        let fps: Vec<String> = {
            let db = shared.db();
            let Ok(mut stmt) = db.prepare("SELECT fingerprint FROM videos WHERE duration_s > 0") else { return };
            let rows = stmt.query_map([], |r| r.get(0)).and_then(|r| r.collect::<rusqlite::Result<_>>());
            rows.unwrap_or_default()
        };
        let indexed = {
            let set = lock(&self.indexed);
            fps.iter().filter(|fp| set.contains(*fp)).count()
        };
        self.update(|s| {
            s.total = fps.len();
            s.indexed = indexed;
        });
    }

    fn is_running(&self) -> bool {
        lock(&self.status).state == IndexState::Running
    }

    pub fn start_indexing(&self, shared: &Shared) -> Result<()> {
        set_setting(&shared.db(), SETTING, IndexState::Running.as_setting())?;
        self.unload_model.store(false, Ordering::Release);
        lock(&self.failed).clear();
        self.update(|s| {
            let was_stopped = s.state == IndexState::Stopped;
            s.state = IndexState::Running;
            s.enabled = true;
            s.error = None;
            s.offline = 0;
            s.missing = 0;
            s.failed = 0;
            if was_stopped {
                s.seconds_per_video = None;
            }
        });
        self.recount(shared);
        self.poke();
        Ok(())
    }

    pub fn pause_indexing(&self, shared: &Shared) -> Result<()> {
        set_setting(&shared.db(), SETTING, IndexState::Paused.as_setting())?;
        self.update(|s| {
            s.state = IndexState::Paused;
            s.enabled = false;
        });
        self.poke();
        Ok(())
    }

    pub fn stop_indexing(&self, shared: &Shared) -> Result<()> {
        set_setting(&shared.db(), SETTING, IndexState::Stopped.as_setting())?;
        self.unload_model.store(true, Ordering::Release);
        lock(&self.failed).clear();
        self.update(|s| {
            s.state = IndexState::Stopped;
            s.enabled = false;
            s.working = false;
            s.current = None;
            s.seconds_per_video = None;
            s.error = None;
            s.offline = 0;
            s.missing = 0;
            s.failed = 0;
        });
        self.poke();
        Ok(())
    }

    pub fn set_enabled(&self, shared: &Shared, enabled: bool) -> Result<()> {
        if enabled {
            self.start_indexing(shared)
        } else {
            self.pause_indexing(shared)
        }
    }

    fn finish_idle_pass(&self, shared: &Shared, skipped: &mut Skipped) {
        let fps: HashSet<String> = {
            let db = shared.db();
            let Ok(mut stmt) = db.prepare("SELECT fingerprint FROM videos WHERE duration_s > 0") else { return };
            let rows = stmt.query_map([], |r| r.get(0)).and_then(|r| r.collect::<rusqlite::Result<_>>());
            rows.unwrap_or_default()
        };
        let indexed_set = lock(&self.indexed).clone();
        let indexed = fps.iter().filter(|fp| indexed_set.contains(*fp)).count();
        skipped.offline.retain(|fp| fps.contains(fp) && !indexed_set.contains(fp));
        skipped.missing.retain(|fp| fps.contains(fp) && !indexed_set.contains(fp));
        let failed_count = {
            let mut failed = lock(&self.failed);
            failed.retain(|fp| fps.contains(fp) && !indexed_set.contains(fp));
            failed.len()
        };
        let offline = skipped.offline.len();
        let missing = skipped.missing.len();
        self.update(|s| {
            s.total = fps.len();
            s.indexed = indexed;
            s.working = false;
            s.current = None;
            if s.state == IndexState::Running {
                s.offline = offline;
                s.missing = missing;
                s.failed = failed_count;
            }
        });
    }

    // ---------- model download ----------

    /// Download the model files that are missing (in the background), then switch indexing on.
    pub fn download(self: &Arc<Self>, shared: Arc<Shared>) {
        if lock(&self.status).model == "downloading" {
            return;
        }
        self.cancel_download.store(false, Ordering::Relaxed);
        self.update(|s| {
            s.model = "downloading";
            s.downloaded = 0;
            s.download_total = download::total_bytes(&FILES);
            s.error = None;
        });
        let me = self.clone();
        std::thread::spawn(move || match me.fetch_files() {
            Ok(()) => {
                me.update(|s| s.model = "ready");
                let _ = me.set_enabled(&shared, true);
            }
            Err(e) => {
                let cancelled = me.cancel_download.load(Ordering::Relaxed);
                me.update(|s| {
                    s.model = "missing";
                    s.error = (!cancelled).then(|| format!("Download failed: {e}"));
                });
            }
        });
    }

    pub fn cancel_download(&self) {
        self.cancel_download.store(true, Ordering::Relaxed);
    }

    fn fetch_files(&self) -> Result<()> {
        download::fetch(&self.dir, REPO, &FILES, &self.cancel_download, |done| self.update(|s| s.downloaded = done))
    }

    // ---------- indexing ----------

    fn frame_loop(&self, shared: &Shared, wake: Receiver<()>, jobs: std::sync::mpsc::SyncSender<FrameJob>) {
        let mut skipped = Skipped::default();
        std::thread::sleep(crate::autostart::indexing_wait());
        // Clean out frames of videos that left the library while the app was closed.
        self.prune(shared);
        loop {
            let ready = {
                let s = lock(&self.status);
                s.state == IndexState::Running && s.model == "ready"
            };
            let next = if ready {
                let indexed = lock(&self.indexed).clone();
                let in_flight = lock(&self.in_flight).clone();
                let failed = lock(&self.failed).clone();
                next_video(shared, |fp| indexed.contains(fp) || in_flight.contains(fp) || failed.contains(fp), &mut skipped)
            } else {
                None
            };
            let Some((fp, name, duration, path)) = next else {
                self.frame_working.store(false, Ordering::Release);
                if !ready {
                    if lock(&self.in_flight).is_empty() {
                        self.update(|s| {
                            s.working = false;
                            s.current = None;
                        });
                    }
                } else if lock(&self.in_flight).is_empty() {
                    self.finish_idle_pass(shared, &mut skipped);
                }
                // Idle: look again when asked to, or every couple of minutes for new videos
                // and newly connected drives.
                match wake.recv_timeout(Duration::from_secs(120)) {
                    Err(RecvTimeoutError::Disconnected) => return,
                    _ => {
                        while wake.try_recv().is_ok() {}
                        skipped.clear();
                        self.recount(shared);
                    }
                }
                continue;
            };
            self.frame_working.store(true, Ordering::Release);
            let started = Instant::now();
            self.update(|s| {
                s.working = true;
                s.current = Some(name.clone());
            });
            let Some(ffmpeg) = resolve(&shared.db(), Tool::Ffmpeg) else {
                self.frame_working.store(false, Ordering::Release);
                self.update(|s| {
                    s.working = false;
                    s.current = None;
                    s.error = Some("ffmpeg wasn't found, so frames can't be taken from videos".into());
                });
                let _ = wake.recv_timeout(Duration::from_secs(120));
                continue;
            };
            // All frames at once: each grab is mostly seeking and decoding one picture.
            let frames: Vec<(usize, f64, Vec<u8>)> = std::thread::scope(|scope| {
                let handles: Vec<_> = (0..FRAMES_PER_VIDEO)
                    .map(|i| {
                        let at = duration * (i as f64 + 0.5) / FRAMES_PER_VIDEO as f64;
                        let jpg = shared.thumbs_dir.join(frame_name(&fp, i));
                        let (ffmpeg, path) = (&ffmpeg, &path);
                        scope.spawn(move || crate::media::clip_frame(ffmpeg, path, at, &jpg).ok().map(|rgb| (i, at, rgb)))
                    })
                    .collect();
                handles.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
            });
            if !self.is_running() {
                continue;
            }
            if frames.is_empty() {
                lock(&self.failed).insert(fp);
                continue;
            }
            lock(&self.in_flight).insert(fp.clone());
            if jobs.send(FrameJob { fingerprint: fp, name, frames, started }).is_err() {
                return;
            }
        }
    }

    fn embed_loop(&self, shared: &Shared, jobs: Receiver<FrameJob>) {
        let threads = std::thread::available_parallelism().map(|n| (n.get() / 2).max(1)).unwrap_or(2);
        let mut vision: Option<clip::Vision> = None;
        // When the previous video was finished, for the rate: frames for the next video are taken
        // while this one runs, so time per video is the gap between finishes.
        let mut last_done: Option<Instant> = None;
        let mut idle_since = Instant::now();
        loop {
            let job = match jobs.recv_timeout(Duration::from_secs(1)) {
                Ok(job) => job,
                // Nothing to do for a while (or explicitly stopped): give the model's memory back.
                Err(RecvTimeoutError::Timeout) => {
                    if self.unload_model.swap(false, Ordering::AcqRel)
                        || (vision.is_some() && idle_since.elapsed() >= Duration::from_secs(60))
                    {
                        vision = None;
                        last_done = None;
                    }
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => return,
            };
            let fp = job.fingerprint.clone();
            if !self.is_running() {
                if self.unload_model.swap(false, Ordering::AcqRel) {
                    vision = None;
                    last_done = None;
                }
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            }
            if vision.is_none() {
                match clip::Vision::load(&self.dir.join("vision_model.onnx"), threads) {
                    Ok(v) => {
                        let (gpu, name) = (v.gpu, v.device.clone());
                        self.update(|s| {
                            s.gpu = Some(gpu);
                            s.gpu_name = name;
                            s.error = None;
                        });
                        vision = Some(v);
                    }
                    Err(e) => {
                        self.update(|s| {
                            s.error = Some(e.to_string());
                            s.state = IndexState::Paused;
                            s.enabled = false;
                            s.working = false;
                            s.current = None;
                        });
                        self.finish_job(&fp);
                        idle_since = Instant::now();
                        continue;
                    }
                }
            }
            let Some(model) = vision.as_mut() else {
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            };
            let mut pixels = Vec::with_capacity(job.frames.len() * 3 * clip::SIDE * clip::SIDE);
            for (_, _, rgb) in &job.frames {
                clip::push_pixels(rgb, &mut pixels);
            }
            let vectors = match model.embed(pixels, job.frames.len()) {
                Ok(v) => v,
                Err(e) => {
                    lock(&self.failed).insert(fp.clone());
                    self.update(|s| s.error = Some(format!("{}: {e}", job.name)));
                    self.finish_job(&fp);
                    idle_since = Instant::now();
                    continue;
                }
            };
            if !self.is_running() {
                if self.unload_model.swap(false, Ordering::AcqRel) {
                    vision = None;
                    last_done = None;
                }
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            }
            if let Err(e) = self.store(&job, &vectors) {
                lock(&self.failed).insert(fp.clone());
                self.update(|s| s.error = Some(e.to_string()));
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            }
            let secs = last_done.filter(|t| *t > job.started).unwrap_or(job.started).elapsed().as_secs_f64();
            last_done = Some(Instant::now());
            let total = {
                let db = shared.db();
                db.query_row("SELECT COUNT(*) FROM videos WHERE duration_s > 0", [], |r| r.get::<_, i64>(0)).unwrap_or(0)
            };
            self.update(|s| {
                s.indexed += 1;
                s.total = (total as usize).max(s.indexed);
                // A smoothed rate: steady enough for an estimate, quick to follow a change of drive.
                s.seconds_per_video = Some(s.seconds_per_video.map_or(secs, |r| r * 0.9 + secs * 0.1));
            });
            if self.unload_model.swap(false, Ordering::AcqRel) {
                vision = None;
                last_done = None;
            }
            self.finish_job(&fp);
            idle_since = Instant::now();
        }
    }

    fn finish_job(&self, fp: &str) {
        let empty = {
            let mut in_flight = lock(&self.in_flight);
            in_flight.remove(fp);
            in_flight.is_empty()
        };
        if empty && !self.frame_working.load(Ordering::Acquire) {
            self.poke();
        }
    }

    fn store(&self, job: &FrameJob, vectors: &[Vec<f32>]) -> Result<()> {
        {
            let mut db = lock(&self.db);
            let tx = db.transaction()?;
            for ((idx, at, _), v) in job.frames.iter().zip(vectors) {
                tx.execute(
                    "INSERT OR REPLACE INTO frames(fingerprint, idx, at_s, embedding) VALUES (?1, ?2, ?3, ?4)",
                    params![job.fingerprint, *idx as i64, at, to_bytes(v)],
                )?;
            }
            tx.commit()?;
        }
        if let Some(index) = lock(&self.index).as_mut() {
            for ((idx, at, _), v) in job.frames.iter().zip(vectors) {
                index.add(&job.fingerprint, *idx as u8, *at as f32, v);
            }
        }
        lock(&self.indexed).insert(job.fingerprint.clone());
        Ok(())
    }

    /// Drop frames of videos no longer in the library, with their pictures.
    fn prune(&self, shared: &Shared) {
        let known: HashSet<String> = {
            let db = shared.db();
            let Ok(mut stmt) = db.prepare("SELECT fingerprint FROM videos") else { return };
            let rows = stmt.query_map([], |r| r.get(0)).and_then(|r| r.collect::<rusqlite::Result<_>>());
            match rows {
                Ok(r) => r,
                Err(_) => return,
            }
        };
        let gone: Vec<String> = lock(&self.indexed).iter().filter(|fp| !known.contains(*fp)).cloned().collect();
        if gone.is_empty() {
            return;
        }
        {
            let db = lock(&self.db);
            for fp in &gone {
                let _ = db.execute("DELETE FROM frames WHERE fingerprint = ?", [fp]);
                let _ = db.execute("DELETE FROM dup_scanned WHERE fingerprint = ?", [fp]);
                let _ = db.execute("DELETE FROM visual_duplicates WHERE fp_a = ?1 OR fp_b = ?1", [fp]);
                for i in 0..FRAMES_PER_VIDEO {
                    let _ = std::fs::remove_file(shared.thumbs_dir.join(frame_name(fp, i)));
                }
            }
        }
        let mut indexed = lock(&self.indexed);
        for fp in &gone {
            indexed.remove(fp);
        }
        *lock(&self.index) = None;
    }

    // ---------- search ----------

    fn with_index<T>(&self, f: impl FnOnce(&Index) -> T) -> Result<T> {
        let mut guard = lock(&self.index);
        if guard.is_none() {
            let mut index = Index { fingerprints: Vec::new(), frames: Vec::new(), vectors: Vec::new(), by_fp: HashMap::new() };
            let db = lock(&self.db);
            let mut stmt = db.prepare("SELECT fingerprint, idx, at_s, embedding FROM frames")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let fp: String = r.get(0)?;
                let blob: Vec<u8> = r.get(3)?;
                let v = from_bytes(&blob);
                if v.len() == clip::DIM {
                    index.add(&fp, r.get::<_, i64>(1)? as u8, r.get::<_, f64>(2)? as f32, &v);
                }
            }
            *guard = Some(index);
        }
        Ok(f(guard.as_ref().expect("index loaded")))
    }

    /// Videos ranked by their best frame against `query`, leaving out `exclude`.
    fn rank(&self, shared: &Shared, query: &[f32], exclude: Option<&str>) -> Result<Vec<VisualHit>> {
        let best: Vec<(String, u8, f32, f32)> = self.with_index(|index| {
            let mut best: HashMap<u32, (u8, f32, f32)> = HashMap::new();
            for (k, (slot, idx, at)) in index.frames.iter().enumerate() {
                let v = &index.vectors[k * clip::DIM..(k + 1) * clip::DIM];
                let score: f32 = v.iter().zip(query).map(|(a, b)| a * b).sum();
                let e = best.entry(*slot).or_insert((*idx, *at, f32::MIN));
                if score > e.2 {
                    *e = (*idx, *at, score);
                }
            }
            let mut out: Vec<(String, u8, f32, f32)> = best
                .into_iter()
                .map(|(slot, (idx, at, score))| (index.fingerprints[slot as usize].clone(), idx, at, score))
                .filter(|(fp, ..)| Some(fp.as_str()) != exclude)
                .collect();
            out.sort_by(|a, b| b.3.total_cmp(&a.3));
            // Extra room for fingerprints that have since left the library.
            out.truncate(RESULTS * 2);
            out
        })?;
        if best.is_empty() {
            return Ok(Vec::new());
        }
        let marks = vec!["?"; best.len()].join(",");
        let params: Vec<&dyn ToSql> = best.iter().map(|(fp, ..)| fp as &dyn ToSql).collect();
        let videos = load_videos(&shared.db(), &shared.thumbs_dir, &format!("v.fingerprint IN ({marks})"), &params, "")?;
        let mut by_fp: HashMap<String, LibraryVideo> = videos.into_iter().map(|v| (v.fingerprint.clone(), v)).collect();
        Ok(best
            .into_iter()
            .filter_map(|(fp, idx, at, score)| {
                by_fp.remove(&fp).map(|video| VisualHit { frame: frame_name(&fp, idx as usize), video, at_s: at as f64, score })
            })
            .take(RESULTS)
            .collect())
    }

    /// Videos whose frames look most like `query` ("a beach at sunset").
    pub fn search(&self, shared: &Shared, query: &str) -> Result<Vec<VisualHit>> {
        if lock(&self.status).model != "ready" {
            return Err(Error::msg("The visual search model isn't downloaded yet"));
        }
        let vector = {
            let mut text = lock(&self.text);
            if text.is_none() {
                *text = Some(clip::Text::load(
                    &self.dir.join("text_model.onnx"),
                    &self.dir.join("vocab.json"),
                    &self.dir.join("merges.txt"),
                )?);
            }
            text.as_mut().expect("text model loaded").embed(query)?
        };
        self.rank(shared, &vector, None)
    }

    /// Videos that look like this one: the average of its frames, matched against everyone else's.
    pub fn similar(&self, shared: &Shared, video_id: i64) -> Result<Vec<VisualHit>> {
        let fp: String = shared.db().query_row("SELECT fingerprint FROM videos WHERE id = ?", [video_id], |r| r.get(0))?;
        let mean = self.with_index(|index| {
            let slot = *index.by_fp.get(&fp)?;
            let mut sum = vec![0f32; clip::DIM];
            for (k, (s, ..)) in index.frames.iter().enumerate() {
                if *s == slot {
                    for (acc, x) in sum.iter_mut().zip(&index.vectors[k * clip::DIM..(k + 1) * clip::DIM]) {
                        *acc += x;
                    }
                }
            }
            clip::normalize(&mut sum);
            Some(sum)
        })?;
        let mean = mean.ok_or_else(|| Error::msg("This video hasn't been indexed for visual search yet"))?;
        self.rank(shared, &mean, Some(&fp))
    }

    /// Cached visual duplicate pairs `(fp_a, fp_b, similarity)` from `visual.db`.
    pub fn duplicate_pairs(&self) -> Result<Vec<(String, String, f32)>> {
        let db = lock(&self.db);
        let mut stmt = db.prepare("SELECT fp_a, fp_b, score FROM visual_duplicates")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, f64>(2)? as f32)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Cached visual duplicates `(fp, similarity)` for a single video `fp`.
    pub fn duplicate_of(&self, fp: &str) -> Result<Vec<(String, f32)>> {
        let db = lock(&self.db);
        let mut stmt = db.prepare(
            "SELECT CASE WHEN fp_a = ?1 THEN fp_b ELSE fp_a END, score
             FROM visual_duplicates WHERE fp_a = ?1 OR fp_b = ?1",
        )?;
        let rows = stmt
            .query_map([fp], |r| Ok((r.get(0)?, r.get::<_, f64>(1)? as f32)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Spawn a background visual duplicate scan if one isn't already running.
    pub fn scan_duplicates(self: &Arc<Self>, shared: Arc<Shared>, force: bool) {
        let me = self.clone();
        std::thread::Builder::new()
            .name("visual-dups".into())
            .spawn(move || {
                let _ = me.scan_duplicates_sync(&shared, force);
            })
            .ok();
    }

    /// Compare indexed video frames across the library, saving discovered pairs to `visual_duplicates`
    /// and emitting live progress on `VisualStatus`.
    pub fn scan_duplicates_sync(&self, shared: &Shared, force: bool) -> Result<usize> {
        if self.dup_running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Ok(0);
        }
        struct Reset<'a>(&'a AtomicBool);
        impl Drop for Reset<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = Reset(&self.dup_running);

        if force {
            let db = lock(&self.db);
            db.execute("DELETE FROM dup_scanned", [])?;
            db.execute("DELETE FROM visual_duplicates", [])?;
        }

        // Read durations from library db without holding the lock during frame comparison.
        let durations: HashMap<String, f64> = {
            let db = shared.db();
            let mut stmt = db.prepare("SELECT fingerprint, COALESCE(duration_s, 0.0) FROM videos")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            rows
        };

        let already: HashSet<String> = {
            let db = lock(&self.db);
            let mut stmt = db.prepare("SELECT fingerprint FROM dup_scanned")?;
            let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };

        // Snapshot frame vectors out of `self.index` so the index lock isn't held while comparing.
        struct Entry {
            fp: String,
            duration: f64,
            frames: Vec<(u8, Vec<f32>)>,
            centered: Vec<(u8, Vec<f32>)>,
            mean: Vec<f32>,
            already_scanned: bool,
        }
        let mut entries: Vec<Entry> = self.with_index(|index| {
            let n_videos = index.fingerprints.len();
            let mut by_slot: Vec<Vec<(u8, Vec<f32>)>> = vec![Vec::new(); n_videos];
            let mut global_mean = vec![0f32; clip::DIM];
            let mut total_frames = 0usize;
            for (k, &(slot, idx, _)) in index.frames.iter().enumerate() {
                let v = &index.vectors[k * clip::DIM..(k + 1) * clip::DIM];
                for (acc, x) in global_mean.iter_mut().zip(v) {
                    *acc += *x;
                }
                total_frames += 1;
                by_slot[slot as usize].push((idx, v.to_vec()));
            }
            if total_frames > 0 {
                let inv = 1.0 / total_frames as f32;
                for x in &mut global_mean {
                    *x *= inv;
                }
            }
            let use_centered = n_videos >= 8;
            let mut out = Vec::new();
            for (slot, mut frames) in by_slot.into_iter().enumerate() {
                if frames.len() < MIN_DUP_FRAMES {
                    continue;
                }
                let fp = index.fingerprints[slot].clone();
                let Some(&duration) = durations.get(&fp) else { continue };
                frames.sort_by_key(|(idx, _)| *idx);
                let mut mean = vec![0f32; clip::DIM];
                let mut centered = Vec::with_capacity(frames.len());
                for (idx, v) in &frames {
                    for (acc, x) in mean.iter_mut().zip(v) {
                        *acc += *x;
                    }
                    if use_centered {
                        let mut c: Vec<f32> = v.iter().zip(&global_mean).map(|(x, g)| x - g).collect();
                        clip::normalize(&mut c);
                        centered.push((*idx, c));
                    }
                }
                clip::normalize(&mut mean);
                let already_scanned = already.contains(&fp);
                out.push(Entry { fp, duration, frames, centered, mean, already_scanned });
            }
            out
        })?;

        entries.sort_by(|a, b| a.duration.total_cmp(&b.duration).then_with(|| a.fp.cmp(&b.fp)));
        let total = entries.len();
        let mut done = entries.iter().filter(|e| e.already_scanned).count();
        if done == total {
            self.update(|s| {
                s.dup_scanning = false;
                s.dup_done = total;
                s.dup_total = total;
            });
            return Ok(0);
        }

        self.update(|s| {
            s.dup_scanning = true;
            s.dup_done = done;
            s.dup_total = total;
        });

        let mut pending_fps: Vec<String> = Vec::new();
        let mut pending_pairs: Vec<(String, String, f32)> = Vec::new();
        let mut total_found = 0usize;

        for i in 0..total {
            if entries[i].already_scanned {
                continue;
            }
            let e_i = &entries[i];
            for j in 0..total {
                if i == j {
                    continue;
                }
                let e_j = &entries[j];
                // When both are unscanned, only compare in one direction (j > i).
                if !e_j.already_scanned && j < i {
                    continue;
                }
                // If both have known durations, they must be within DUP_DURATION_RATIO (80%).
                if e_i.duration > 0.0 && e_j.duration > 0.0 {
                    if e_j.duration < e_i.duration * DUP_DURATION_RATIO {
                        continue;
                    }
                    if e_j.duration * DUP_DURATION_RATIO > e_i.duration {
                        break;
                    }
                }
                if dot(&e_i.mean, &e_j.mean) < VISUAL_MEAN_PREFILTER {
                    continue;
                }
                let sim = aligned_similarity(&e_i.frames, &e_j.frames);
                if sim < VISUAL_DUP_THRESHOLD {
                    continue;
                }
                if !e_i.centered.is_empty() && aligned_similarity(&e_i.centered, &e_j.centered) < 0.85 {
                    continue;
                }
                let (a, b) = if e_i.fp <= e_j.fp {
                    (e_i.fp.clone(), e_j.fp.clone())
                } else {
                    (e_j.fp.clone(), e_i.fp.clone())
                };
                pending_pairs.push((a, b, sim));
            }
            pending_fps.push(e_i.fp.clone());
            done += 1;

            if pending_fps.len() >= 25 || done == total {
                let mut db = lock(&self.db);
                let tx = db.transaction()?;
                for fp in pending_fps.drain(..) {
                    tx.execute("INSERT OR IGNORE INTO dup_scanned(fingerprint) VALUES (?1)", [fp])?;
                }
                for (a, b, sim) in pending_pairs.drain(..) {
                    tx.execute(
                        "INSERT OR REPLACE INTO visual_duplicates(fp_a, fp_b, score) VALUES (?1, ?2, ?3)",
                        params![a, b, sim as f64],
                    )?;
                    total_found += 1;
                }
                tx.commit()?;
                self.update(|s| {
                    s.dup_done = done;
                    s.dup_total = total;
                });
            }
        }

        self.update(|s| {
            s.dup_scanning = false;
            s.dup_done = total;
            s.dup_total = total;
        });
        Ok(total_found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vectors_round_trip_through_blobs() {
        let v = vec![0.5f32, -1.25, 3.0e-7];
        assert_eq!(from_bytes(&to_bytes(&v)), v);
    }

    /// End to end on a real library: downloads the small model files (the big ones are copied from
    /// `CINEDEX_CLIP_DIR`), indexes a few videos from a copy of a library database
    /// (`CINEDEX_TEST_LIBRARY`) and searches them.
    #[test]
    #[ignore]
    fn indexes_and_searches_a_real_library() {
        let (Some(models), Some(library)) = (std::env::var_os("CINEDEX_CLIP_DIR"), std::env::var_os("CINEDEX_TEST_LIBRARY")) else {
            return;
        };
        let models = PathBuf::from(models);
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("visual")).unwrap();
        for f in ["vision_model.onnx", "text_model.onnx"] {
            std::fs::copy(models.join("onnx").join(f), data.path().join("visual").join(f)).unwrap();
        }
        let db = tempfile::NamedTempFile::new().unwrap();
        std::fs::copy(&library, db.path()).unwrap();
        let shared = Arc::new(Shared::new(crate::db::open(db.path()).unwrap(), thumbs.path().to_path_buf()));
        let visual = Visual::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        assert_eq!(visual.status().model, "missing");

        visual.download(shared.clone());
        let deadline = Instant::now() + Duration::from_secs(120);
        while visual.status().model != "ready" {
            assert!(Instant::now() < deadline && visual.status().error.is_none(), "download: {:?}", visual.status().error);
            std::thread::sleep(Duration::from_millis(200));
        }
        assert!(visual.status().enabled, "indexing starts once the model is there");
        let started = Instant::now();
        while visual.status().indexed < 12 {
            assert!(started.elapsed() < Duration::from_secs(180), "indexing stalled: {:?}", visual.status().error);
            std::thread::sleep(Duration::from_millis(200));
        }
        let s = visual.status();
        println!("{} videos in {:?} · gpu {:?} · {:.2} s/video", s.indexed, started.elapsed(), s.gpu, s.seconds_per_video.unwrap_or(0.0));
        visual.set_enabled(&shared, false).unwrap();

        let started = Instant::now();
        let hits = visual.search(&shared, "a person indoors").unwrap();
        println!("search: {} hits in {:?}, top score {:.3}", hits.len(), started.elapsed(), hits[0].score);
        assert!(hits.len() >= 10);
        assert!(hits.iter().all(|h| thumbs.path().join(&h.frame).exists()), "every hit has its frame picture");
        let like = visual.similar(&shared, hits[0].video.id).unwrap();
        assert!(!like.is_empty() && like.iter().all(|h| h.video.id != hits[0].video.id));
    }

    #[test]
    fn ranks_videos_by_their_best_frame() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        for (fp, path) in [("aa", "D:\\a.mkv"), ("bb", "D:\\b.mkv"), ("cc", "D:\\c.mkv")] {
            crate::library::upsert_video(&shared.db(), fp, 1, None, path, path).unwrap();
        }
        let visual = Visual::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        let unit = |i: usize| {
            let mut v = vec![0f32; clip::DIM];
            v[i] = 1.0;
            v
        };
        // "bb" has one frame pointing exactly at the query; "aa" only comes close.
        let mut near = unit(0);
        near[1] = 1.0;
        clip::normalize(&mut near);
        let job = |fp: &str, n: usize| FrameJob {
            fingerprint: fp.into(),
            name: fp.into(),
            frames: (0..n).map(|i| (i, i as f64 * 10.0, Vec::new())).collect(),
            started: Instant::now(),
        };
        visual.store(&job("aa", 2), &[near.clone(), unit(5)]).unwrap();
        visual.store(&job("bb", 2), &[unit(3), unit(0)]).unwrap();
        visual.store(&job("gone", 1), &[unit(0)]).unwrap();

        let hits = visual.rank(&shared, &unit(0), None).unwrap();
        let order: Vec<&str> = hits.iter().map(|h| h.video.fingerprint.as_str()).collect();
        assert_eq!(order, ["bb", "aa"], "unindexed and unknown videos are left out");
        assert_eq!((hits[0].frame.as_str(), hits[0].at_s), ("bb-v1.jpg", 10.0));

        let id_a = shared.db().query_row("SELECT id FROM videos WHERE fingerprint = 'aa'", [], |r| r.get(0)).unwrap();
        let like_a = visual.similar(&shared, id_a).unwrap();
        assert!(like_a.iter().all(|h| h.video.fingerprint != "aa"), "a video isn't similar to itself");
    }

    #[test]
    fn finds_visual_duplicates_across_reencodes_and_trimmed_intros() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        for (fp, secs) in [("orig", 600.0), ("reencode", 580.0), ("other", 600.0)] {
            let id = crate::library::upsert_video(&shared.db(), fp, 1, None, &format!("D:\\{fp}.mkv"), fp).unwrap();
            shared.db().execute("UPDATE videos SET duration_s = ?1 WHERE id = ?2", params![secs, id]).unwrap();
        }
        let visual = Visual::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        let vec_at = |i: usize, noise: f32| {
            let mut v = vec![0f32; clip::DIM];
            v[i] = 1.0;
            v[i + 1] = noise;
            clip::normalize(&mut v);
            v
        };
        let job = |fp: &str, n: usize| FrameJob {
            fingerprint: fp.into(),
            name: fp.into(),
            frames: (0..n).map(|i| (i, i as f64 * 10.0, Vec::new())).collect(),
            started: Instant::now(),
        };
        // Original 8-frame video.
        let orig: Vec<Vec<f32>> = (0..8).map(|i| vec_at(i * 2, 0.0)).collect();
        // Re-encoded copy with a studio bumper on frame 0 and slight compression noise on frames 1..8.
        let mut reencode: Vec<Vec<f32>> = (0..8).map(|i| vec_at(i * 2, 0.08)).collect();
        reencode[0] = vec_at(100, 0.0);
        // Unrelated video.
        let other: Vec<Vec<f32>> = (0..8).map(|i| vec_at(200 + i * 2, 0.0)).collect();

        visual.store(&job("orig", 8), &orig).unwrap();
        visual.store(&job("reencode", 8), &reencode).unwrap();
        visual.store(&job("other", 8), &other).unwrap();

        let found = visual.scan_duplicates_sync(&shared, false).unwrap();
        assert_eq!(found, 1);
        assert_eq!(visual.status().dup_done, 3);
        assert_eq!(visual.status().dup_total, 3);
        assert!(!visual.status().dup_scanning);

        let pairs = visual.duplicate_pairs().unwrap();
        assert_eq!(pairs.len(), 1);
        assert_eq!((pairs[0].0.as_str(), pairs[0].1.as_str()), ("orig", "reencode"));
        assert!(pairs[0].2 >= VISUAL_DUP_THRESHOLD);

        let dups = visual.duplicate_of("orig").unwrap();
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].0, "reencode");
    }

    #[test]
    fn next_video_distinguishes_offline_drives_from_missing_files() {
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        let add = |fp: &str, path: &str| {
            let id = crate::library::upsert_video(&shared.db(), fp, 1, None, path, fp).unwrap();
            shared.db().execute("UPDATE videos SET duration_s = 60.0 WHERE id = ?1", [id]).unwrap();
            id
        };
        add("live", "D:\\Movies\\live.mkv");
        add("gone_on_d", "D:\\Movies\\deleted.mkv");
        add("on_offline_e", "E:\\Backup\\far.mkv");
        let pathless = add("pathless", "D:\\Movies\\temp.mkv");
        shared.db().execute("DELETE FROM video_files WHERE video_id = ?1", [pathless]).unwrap();
        shared.db().execute("UPDATE videos SET last_known_path = NULL WHERE id = ?1", [pathless]).unwrap();

        let mut skipped = Skipped::default();
        let connected = |letter: &str| letter.eq_ignore_ascii_case("D:");
        let exists = |p: &Path| p == Path::new("D:\\Movies\\live.mkv");

        let first = next_video_with(&shared, |_| false, &mut skipped, connected, exists);
        assert_eq!(first.as_ref().map(|v| v.0.as_str()), Some("live"));
        let done: HashSet<String> = ["live".to_string()].into();
        let second = next_video_with(&shared, |fp| done.contains(fp), &mut skipped, connected, exists);
        assert!(second.is_none());
        assert_eq!(skipped.offline, HashSet::from(["on_offline_e".to_string()]));
        assert_eq!(skipped.missing, HashSet::from(["gone_on_d".to_string(), "pathless".to_string()]));
    }

    #[test]
    fn index_state_transitions_and_settings() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        let visual = Visual::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        assert_eq!(visual.status().state, IndexState::Stopped);
        assert!(!visual.status().enabled);

        visual.start_indexing(&shared).unwrap();
        assert_eq!(visual.status().state, IndexState::Running);
        assert!(visual.status().enabled);
        assert_eq!(get_setting(&shared.db(), SETTING).as_deref(), Some("on"));

        visual.pause_indexing(&shared).unwrap();
        assert_eq!(visual.status().state, IndexState::Paused);
        assert!(!visual.status().enabled);
        assert_eq!(get_setting(&shared.db(), SETTING).as_deref(), Some("paused"));

        visual.stop_indexing(&shared).unwrap();
        assert_eq!(visual.status().state, IndexState::Stopped);
        assert!(!visual.status().enabled);
        assert_eq!(get_setting(&shared.db(), SETTING).as_deref(), Some("off"));
    }
}
