//! People: faces found in every video, grouped into the people they belong to.
//!
//! Each video is looked at in 24 frames. Faces that pass the quality bar are first grouped within
//! the video (one person usually appears in several frames), giving one *appearance* per person
//! per video with a combined fingerprint. A new appearance joins the person whose appearances it
//! matches best on average, or starts a new person. Names, merges and removals are the user's and
//! are never redone by indexing.
//!
//! Like visual search, models live in `<app data>/faces/` with `faces.db`, outside the library
//! database, keyed by fingerprint. Face pictures go beside the thumbnails as `<fp>-f<n>.jpg`.
use crate::download::{self, ModelFile};
use crate::error::{Error, Result};
use crate::face_model::{self, FaceModel, DIM, FRAME_H, FRAME_W};
use crate::library::{load_videos, LibraryVideo, Tag};
use crate::state::{get_setting, set_setting, Shared};
use crate::tools::{resolve, Tool};
use crate::visual::{IndexState, Skipped};
use rusqlite::{params, Connection, OptionalExtension, ToSql};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const FRAMES_PER_VIDEO: usize = 24;
/// Frames grabbed at once; each is a seek and a decode.
const GRAB_THREADS: usize = 8;
/// Faces of one person within a video, and appearances of one person across videos, average at
/// least this similar (chosen in the experiment: 0.45–0.5 looked right).
const SAME_IN_VIDEO: f32 = 0.45;
const SAME_PERSON: f32 = 0.45;
/// Most faces kept per video for grouping (the clearest), which keeps grouping quick.
const MAX_FACES: usize = 150;
const SETTING: &str = "faces_index";

const REPO: &str = "https://huggingface.co/public-data/insightface/resolve/33c1063c49c785b7652d3fd529f86fa4f149392b";
const FILES: [ModelFile; 2] = [
    ModelFile {
        name: "det_10g.onnx",
        remote: "models/buffalo_l/det_10g.onnx",
        size: 16_923_827,
        sha256: "5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91",
    },
    ModelFile {
        name: "w600k_r50.onnx",
        remote: "models/buffalo_l/w600k_r50.onnx",
        size: 174_383_860,
        sha256: "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43",
    },
];

/// Picture of appearance `n` of a video: `<fingerprint>-f<n>.jpg`.
pub fn face_name(fingerprint: &str, n: usize) -> String {
    format!("{fingerprint}-f{n}.jpg")
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FacesStatus {
    /// "missing", "downloading" or "ready".
    pub model: &'static str,
    pub downloaded: u64,
    pub download_total: u64,
    /// Indexing is switched on (true when `state == Running`).
    pub enabled: bool,
    /// "stopped", "paused" or "running".
    pub state: IndexState,
    pub working: bool,
    /// Library videos looked at, out of `total` with a known length.
    pub indexed: usize,
    pub total: usize,
    /// Unindexed videos whose known paths are on drives that aren't connected.
    pub offline: usize,
    /// Unindexed videos whose files don't exist on connected drives (or have no recorded path).
    pub missing: usize,
    /// Unindexed videos that couldn't be read or processed in this session.
    pub failed: usize,
    pub current: Option<String>,
    pub seconds_per_video: Option<f64>,
    pub gpu: Option<bool>,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: i64,
    pub name: Option<String>,
    pub hidden: bool,
    /// Library videos they're in.
    pub videos: usize,
    /// Faces of them found, over all videos.
    pub faces: usize,
    /// `thumb://` name of their clearest face.
    pub cover: String,
    /// Labels assigned directly to this person's profile.
    pub tags: Vec<Tag>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    pub id: i64,
    pub video: LibraryVideo,
    pub face: String,
    pub at_s: f64,
    pub faces: usize,
}

/// Another person and how alike their faces are to someone's (average similarity, 0–1).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarPerson {
    pub person: Person,
    pub similarity: f32,
}

/// A likely name for someone: words that keep coming up in their videos' file and folder names.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NameSuggestion {
    pub name: String,
    /// In how many of `of` videos the name appears.
    pub videos: usize,
    pub of: usize,
}

/// Words in file names that are never anyone's name.
const NOT_NAMES: &[&str] = &[
    "xxx", "com", "www", "net", "org", "p2p", "part", "scene", "the", "and", "with", "her", "his", "for", "in", "on", "of", "to",
    "my", "you", "video", "videos", "clip", "full", "sd", "web", "dl", "rip", "webrip", "x264", "x265", "h264", "h265", "hevc",
    "aac", "mov", "avi", "wmv", "mp4", "mkv", "new", "hd", "uhd", "fhd", "4k",
];

/// Name-like words of a file or folder name: letters only, no noise.
fn name_words(text: &str) -> Vec<String> {
    crate::similar::name_tokens(text)
        .into_iter()
        .filter(|w| w.chars().count() >= 2 && w.chars().all(char::is_alphabetic) && !NOT_NAMES.contains(&w.as_str()))
        .collect()
}

fn title_case(words: &str) -> String {
    words
        .split(' ')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().chain(c).collect::<String>()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Names shared by most of `names` (one file + folder name per video), most common first.
/// Words found all over the library (`common`, e.g. a site's name) aren't names of one person.
fn suggest_names(names: &[String], common: &HashSet<String>) -> Vec<NameSuggestion> {
    let n = names.len();
    if n == 0 {
        return Vec::new();
    }
    // In how many videos each word, and each pair of neighbouring words, appears.
    let (mut pairs, mut singles): (HashMap<String, usize>, HashMap<String, usize>) = (HashMap::new(), HashMap::new());
    for text in names {
        let mut seen_pairs = HashSet::new();
        let mut seen_words = HashSet::new();
        for part in text.split('\n') {
            let words = name_words(part);
            for w in &words {
                if !common.contains(w) {
                    seen_words.insert(w.clone());
                }
            }
            for p in words.windows(2) {
                if p[0] != p[1] && !common.contains(&p[0]) && !common.contains(&p[1]) {
                    seen_pairs.insert(format!("{} {}", p[0], p[1]));
                }
            }
        }
        for p in seen_pairs {
            *pairs.entry(p).or_default() += 1;
        }
        for w in seen_words {
            *singles.entry(w).or_default() += 1;
        }
    }
    let need_pair = 2.max((n * 3).div_ceil(10));
    let need_single = 2.max(n.div_ceil(2));
    let mut found: Vec<(String, usize)> = pairs.into_iter().filter(|(_, c)| *c >= need_pair).collect();
    found.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    // A single word only when it isn't already part of a two-word name.
    let mut words: Vec<(String, usize)> = singles
        .into_iter()
        .filter(|(w, c)| *c >= need_single && w.chars().count() >= 3 && !found.iter().any(|(p, _)| p.split(' ').any(|x| x == w)))
        .collect();
    words.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    found.extend(words);
    found.truncate(3);
    found.into_iter().map(|(name, videos)| NameSuggestion { name: title_case(&name), videos, of: n }).collect()
}

/// A named person at a glance, for their card on the People page.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonSummary {
    pub person: Person,
    pub watched: usize,
    pub total_seconds: f64,
    pub last_watched_at: Option<String>,
    /// The label used most on their videos.
    pub top_label: Option<Tag>,
    /// Fingerprints of a few of their videos (the most screen time first) that have thumbnails.
    pub thumbs: Vec<String>,
    /// Their unwatched video with the most screen time, and when they appear in it.
    pub next: Option<NextUp>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextUp {
    pub video: LibraryVideo,
    pub at_s: f64,
}

/// Someone who shares videos with a person, and how many.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Companion {
    pub person: Person,
    pub together: usize,
}

/// Someone in the videos you've watched lately.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentPerson {
    pub person: Person,
    /// When you last watched a video they're in.
    pub last_watched_at: String,
    /// How many of their videos you've watched.
    pub watched: usize,
}

/// A recently added video whose people Cinedex couldn't match to anyone you've named.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnknownFaces {
    pub video: LibraryVideo,
    /// The people in it, none of them named yet.
    pub people: Vec<VideoPerson>,
}

/// In a video, someone found in fewer frames than this is a passer-by, not who it's about.
const MIN_FACES_IN_VIDEO: i64 = 3;

/// Someone found in a particular video.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPerson {
    pub person_id: i64,
    pub name: Option<String>,
    pub face: String,
    pub at_s: f64,
}

struct FrameJob {
    fingerprint: String,
    name: String,
    frames: Vec<(f64, Vec<u8>)>,
    started: Instant,
}

/// Appearances in memory for matching: id, person, fingerprint and its vector.
struct Known {
    ids: Vec<i64>,
    people: Vec<i64>,
    fingerprints: Vec<String>,
    vectors: Vec<f32>,
}

pub struct Faces {
    dir: PathBuf,
    db: Mutex<Connection>,
    status: Mutex<FacesStatus>,
    /// Fingerprints already looked at (with or without faces).
    done: Mutex<HashSet<String>>,
    /// Fingerprints handed to `detect_loop` and not finished yet.
    in_flight: Mutex<HashSet<String>>,
    /// Fingerprints whose frame extraction or face detection failed in this session.
    failed: Mutex<HashSet<String>>,
    known: Mutex<Known>,
    wake: Mutex<Sender<()>>,
    frame_working: AtomicBool,
    unload_model: AtomicBool,
    cancel_download: AtomicBool,
    emit: Box<dyn Fn(&FacesStatus) + Send + Sync>,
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

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn normalized(mut v: Vec<f32>) -> Vec<f32> {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
    v
}

fn open_db(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         -- Every video looked at, and how many people were found in it.
         CREATE TABLE IF NOT EXISTS scanned (
             fingerprint TEXT PRIMARY KEY,
             appearances INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS people (
             id     INTEGER PRIMARY KEY,
             name   TEXT,
             hidden INTEGER NOT NULL DEFAULT 0,
             cover  TEXT
         );
         -- One person in one video.
         CREATE TABLE IF NOT EXISTS appearances (
             id          INTEGER PRIMARY KEY,
             fingerprint TEXT NOT NULL,
             n           INTEGER NOT NULL,
             person_id   INTEGER NOT NULL REFERENCES people(id),
             embedding   BLOB NOT NULL,
             faces       INTEGER NOT NULL,
             at_s        REAL NOT NULL,
             quality     REAL NOT NULL,
             UNIQUE (fingerprint, n)
         );
         CREATE INDEX IF NOT EXISTS idx_appearances_person ON appearances(person_id);
         -- Labels assigned directly to a person's profile (tag_id references library.db tags.id).
         CREATE TABLE IF NOT EXISTS person_tags (
             person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
             tag_id    INTEGER NOT NULL,
             PRIMARY KEY (person_id, tag_id)
         );
         CREATE INDEX IF NOT EXISTS idx_person_tags_tag ON person_tags(tag_id);",
    )?;
    let _ = conn.execute("ALTER TABLE people ADD COLUMN cover TEXT", []);
    Ok(conn)
}

impl Faces {
    pub fn start(data_dir: &Path, shared: Arc<Shared>, emit: Box<dyn Fn(&FacesStatus) + Send + Sync>) -> Result<Arc<Self>> {
        let dir = data_dir.join("faces");
        std::fs::create_dir_all(&dir)?;
        let db = open_db(&dir.join("faces.db"))?;
        let done: HashSet<String> = {
            let mut stmt = db.prepare("SELECT fingerprint FROM scanned")?;
            let rows = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let known = load_known(&db)?;
        let state = IndexState::from_setting(get_setting(&shared.db(), SETTING).as_deref());
        let enabled = state == IndexState::Running;
        let (wake_tx, wake_rx) = channel();
        let faces = Arc::new(Self {
            db: Mutex::new(db),
            status: Mutex::new(FacesStatus {
                enabled,
                state,
                model: if download::present(&dir, &FILES) { "ready" } else { "missing" },
                ..Default::default()
            }),
            dir,
            done: Mutex::new(done),
            in_flight: Mutex::new(HashSet::new()),
            failed: Mutex::new(HashSet::new()),
            known: Mutex::new(known),
            wake: Mutex::new(wake_tx),
            frame_working: AtomicBool::new(false),
            unload_model: AtomicBool::new(false),
            cancel_download: AtomicBool::new(false),
            emit,
        });
        faces.recount(&shared);

        let (jobs_tx, jobs_rx) = sync_channel::<FrameJob>(1);
        {
            let (faces, shared) = (faces.clone(), shared.clone());
            std::thread::Builder::new()
                .name("faces-frames".into())
                .spawn(move || faces.frame_loop(&shared, wake_rx, jobs_tx))
                .expect("spawn faces frames");
        }
        {
            let faces = faces.clone();
            std::thread::Builder::new()
                .name("faces-detect".into())
                .spawn(move || faces.detect_loop(&shared, jobs_rx))
                .expect("spawn faces detect");
        }
        Ok(faces)
    }

    pub fn status(&self) -> FacesStatus {
        lock(&self.status).clone()
    }

    fn update(&self, f: impl FnOnce(&mut FacesStatus)) {
        let s = {
            let mut s = lock(&self.status);
            f(&mut s);
            s.clone()
        };
        (self.emit)(&s);
    }

    fn recount(&self, shared: &Shared) {
        let fps: Vec<String> = {
            let db = shared.db();
            let Ok(mut stmt) = db.prepare("SELECT fingerprint FROM videos WHERE duration_s > 0") else { return };
            let rows = stmt.query_map([], |r| r.get(0)).and_then(|r| r.collect::<rusqlite::Result<_>>());
            rows.unwrap_or_default()
        };
        let indexed = {
            let done = lock(&self.done);
            fps.iter().filter(|fp| done.contains(*fp)).count()
        };
        self.update(|s| {
            s.total = fps.len();
            s.indexed = indexed;
        });
    }

    fn is_running(&self) -> bool {
        lock(&self.status).state == IndexState::Running
    }

    /// Look for work now (e.g. after a scan found new videos) instead of at the next check.
    pub fn wake(&self) {
        let _ = lock(&self.wake).send(());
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
        self.wake();
        Ok(())
    }

    pub fn pause_indexing(&self, shared: &Shared) -> Result<()> {
        set_setting(&shared.db(), SETTING, IndexState::Paused.as_setting())?;
        self.update(|s| {
            s.state = IndexState::Paused;
            s.enabled = false;
        });
        self.wake();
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
        self.wake();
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
        let done = lock(&self.done).clone();
        let indexed = fps.iter().filter(|fp| done.contains(*fp)).count();
        skipped.offline.retain(|fp| fps.contains(fp) && !done.contains(fp));
        skipped.missing.retain(|fp| fps.contains(fp) && !done.contains(fp));
        let failed_count = {
            let mut failed = lock(&self.failed);
            failed.retain(|fp| fps.contains(fp) && !done.contains(fp));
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
        std::thread::spawn(move || {
            match download::fetch(&me.dir, REPO, &FILES, &me.cancel_download, |done| me.update(|s| s.downloaded = done)) {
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
            }
        });
    }

    pub fn cancel_download(&self) {
        self.cancel_download.store(true, Ordering::Relaxed);
    }

    // ---------- indexing ----------

    fn frame_loop(&self, shared: &Shared, wake: Receiver<()>, jobs: SyncSender<FrameJob>) {
        let mut skipped = Skipped::default();
        std::thread::sleep(crate::autostart::indexing_wait());
        self.prune(shared);
        loop {
            let ready = {
                let s = lock(&self.status);
                s.state == IndexState::Running && s.model == "ready"
            };
            let next = if ready {
                let done = lock(&self.done).clone();
                let in_flight = lock(&self.in_flight).clone();
                let failed = lock(&self.failed).clone();
                crate::visual::next_video(shared, |fp| done.contains(fp) || in_flight.contains(fp) || failed.contains(fp), &mut skipped)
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
            let times: Vec<f64> = (0..FRAMES_PER_VIDEO).map(|i| duration * (i as f64 + 0.5) / FRAMES_PER_VIDEO as f64).collect();
            let mut frames: Vec<(f64, Vec<u8>)> = Vec::new();
            for chunk in times.chunks(GRAB_THREADS) {
                if !self.is_running() {
                    break;
                }
                let grabbed: Vec<(f64, Vec<u8>)> = std::thread::scope(|scope| {
                    let handles: Vec<_> = chunk
                        .iter()
                        .map(|&at| {
                            let (ffmpeg, path) = (&ffmpeg, &path);
                            scope.spawn(move || crate::media::raw_frame(ffmpeg, path, at, FRAME_W, FRAME_H).ok().map(|f| (at, f)))
                        })
                        .collect();
                    handles.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
                });
                frames.extend(grabbed);
            }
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

    fn detect_loop(&self, shared: &Shared, jobs: Receiver<FrameJob>) {
        let mut model: Option<FaceModel> = None;
        let mut last_done: Option<Instant> = None;
        let mut idle_since = Instant::now();
        loop {
            let job = match jobs.recv_timeout(Duration::from_secs(1)) {
                Ok(job) => job,
                Err(RecvTimeoutError::Timeout) => {
                    if self.unload_model.swap(false, Ordering::AcqRel)
                        || (model.is_some() && idle_since.elapsed() >= Duration::from_secs(60))
                    {
                        model = None;
                        last_done = None;
                    }
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => return,
            };
            let fp = job.fingerprint.clone();
            if !self.is_running() {
                if self.unload_model.swap(false, Ordering::AcqRel) {
                    model = None;
                    last_done = None;
                }
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            }
            if model.is_none() {
                match FaceModel::load(&self.dir.join("det_10g.onnx"), &self.dir.join("w600k_r50.onnx")) {
                    Ok(m) => {
                        let gpu = m.gpu;
                        self.update(|s| {
                            s.gpu = Some(gpu);
                            s.error = None;
                        });
                        model = Some(m);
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
            let Some(m) = model.as_mut() else {
                self.finish_job(&fp);
                idle_since = Instant::now();
                continue;
            };
            match self.process(shared, m, &job) {
                Ok(true) => {}
                Ok(false) => {
                    if self.unload_model.swap(false, Ordering::AcqRel) {
                        model = None;
                        last_done = None;
                    }
                    self.finish_job(&fp);
                    idle_since = Instant::now();
                    continue;
                }
                Err(e) => {
                    lock(&self.failed).insert(fp.clone());
                    self.update(|s| s.error = Some(format!("{}: {e}", job.name)));
                    self.finish_job(&fp);
                    idle_since = Instant::now();
                    continue;
                }
            }
            let secs = last_done.filter(|t| *t > job.started).unwrap_or(job.started).elapsed().as_secs_f64();
            last_done = Some(Instant::now());
            self.update(|s| {
                s.indexed += 1;
                s.total = s.total.max(s.indexed);
                s.seconds_per_video = Some(s.seconds_per_video.map_or(secs, |r| r * 0.9 + secs * 0.1));
            });
            if self.unload_model.swap(false, Ordering::AcqRel) {
                model = None;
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
            self.wake();
        }
    }

    /// Find the faces in a video's frames, group them into appearances and file each under a person.
    /// Returns `Ok(false)` if paused or stopped before finishing.
    fn process(&self, shared: &Shared, model: &mut FaceModel, job: &FrameJob) -> Result<bool> {
        // (frame, face)
        let mut found: Vec<(usize, face_model::Face)> = Vec::new();
        for (i, (_, rgb)) in job.frames.iter().enumerate() {
            if !self.is_running() {
                return Ok(false);
            }
            found.extend(model.faces(rgb)?.into_iter().map(|f| (i, f)));
        }
        if !self.is_running() {
            return Ok(false);
        }
        found.sort_by(|a, b| b.1.quality.total_cmp(&a.1.quality));
        found.truncate(MAX_FACES);
        let groups = face_model::group(found.len(), SAME_IN_VIDEO, |i, j| dot(&found[i].1.embedding, &found[j].1.embedding));

        let mut appearances = Vec::new();
        for (n, members) in groups.iter().enumerate() {
            let mut sum = vec![0f32; DIM];
            for &i in members {
                sum.iter_mut().zip(&found[i].1.embedding).for_each(|(a, x)| *a += x);
            }
            // Members are in quality order, so the first is the clearest face.
            let best = members.iter().copied().min().expect("groups aren't empty");
            let (frame, face) = &found[best];
            let jpeg = face_model::crop_jpeg(&job.frames[*frame].1, &face.bbox)?;
            std::fs::write(shared.thumbs_dir.join(face_name(&job.fingerprint, n)), jpeg)?;
            appearances.push((n, normalized(sum), members.len(), job.frames[*frame].0, face.quality));
        }
        self.file(&job.fingerprint, appearances)?;
        Ok(true)
    }

    /// Save a video's appearances, each joining the best-matching person or a new one.
    fn file(&self, fingerprint: &str, appearances: Vec<(usize, Vec<f32>, usize, f64, f32)>) -> Result<()> {
        let mut known = lock(&self.known);
        let known = &mut *known;
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        // Each person appears at most once per video.
        let mut taken: HashSet<i64> = HashSet::new();
        for (n, vector, faces, at_s, quality) in &appearances {
            let person = match best_person(&known, vector, &taken) {
                Some(p) => p,
                None => {
                    tx.execute("INSERT INTO people DEFAULT VALUES", [])?;
                    tx.last_insert_rowid()
                }
            };
            taken.insert(person);
            tx.execute(
                "INSERT OR REPLACE INTO appearances(fingerprint, n, person_id, embedding, faces, at_s, quality)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![fingerprint, *n as i64, person, to_bytes(vector), *faces as i64, at_s, *quality as f64],
            )?;
            known.ids.push(tx.last_insert_rowid());
            known.people.push(person);
            known.fingerprints.push(fingerprint.to_string());
            known.vectors.extend_from_slice(vector);
        }
        tx.execute(
            "INSERT OR REPLACE INTO scanned(fingerprint, appearances) VALUES (?1, ?2)",
            params![fingerprint, appearances.len() as i64],
        )?;
        tx.commit()?;
        lock(&self.done).insert(fingerprint.to_string());
        Ok(())
    }

    /// Forget appearances of videos that left the library, and people left with none.
    fn prune(&self, shared: &Shared) {
        let known_fps: HashSet<String> = {
            let db = shared.db();
            let Ok(mut stmt) = db.prepare("SELECT fingerprint FROM videos") else { return };
            match stmt.query_map([], |r| r.get(0)).and_then(|r| r.collect::<rusqlite::Result<_>>()) {
                Ok(r) => r,
                Err(_) => return,
            }
        };
        let mut gone: HashSet<String> = lock(&self.done).iter().filter(|fp| !known_fps.contains(*fp)).cloned().collect();
        if let Ok(mut stmt) = lock(&self.db).prepare("SELECT DISTINCT fingerprint FROM appearances") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for fp in rows.flatten() {
                    if !known_fps.contains(&fp) {
                        gone.insert(fp);
                    }
                }
            }
        }
        if gone.is_empty() {
            return;
        }
        {
            let db = lock(&self.db);
            for fp in &gone {
                let count: i64 = db.query_row("SELECT appearances FROM scanned WHERE fingerprint = ?", [fp], |r| r.get(0)).unwrap_or(0);
                for n in 0..count as usize {
                    let _ = std::fs::remove_file(shared.thumbs_dir.join(face_name(fp, n)));
                }
                let _ = db.execute("DELETE FROM appearances WHERE fingerprint = ?", [fp]);
                let _ = db.execute("DELETE FROM scanned WHERE fingerprint = ?", [fp]);
            }
            let _ = db.execute(
                "DELETE FROM people WHERE name IS NULL
                 AND id NOT IN (SELECT person_id FROM appearances)
                 AND id NOT IN (SELECT person_id FROM person_tags)",
                [],
            );
            if let Ok(k) = load_known(&db) {
                *lock(&self.known) = k;
            }
        }
        let mut done = lock(&self.done);
        for fp in &gone {
            done.remove(fp);
        }
    }

    // ---------- people ----------

    /// Everyone found or named, most videos first. Only library videos count.
    pub fn people(&self, shared: &Shared) -> Result<Vec<Person>> {
        let (library, all_tags): (HashSet<String>, HashMap<i64, Tag>) = {
            let db = shared.db();
            let mut stmt = db.prepare("SELECT fingerprint FROM videos")?;
            let fps = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let mut tstmt = db.prepare("SELECT id, name, color FROM tags")?;
            let tags = tstmt
                .query_map([], |r| {
                    let id: i64 = r.get(0)?;
                    Ok((id, Tag { id, name: r.get(1)?, color: r.get(2)? }))
                })?
                .collect::<rusqlite::Result<_>>()?;
            (fps, tags)
        };
        let db = lock(&self.db);
        let mut people: HashMap<i64, Person> = HashMap::new();
        let mut cover_quality: HashMap<i64, f64> = HashMap::new();
        let mut chosen_cover: HashMap<i64, String> = HashMap::new();
        let mut valid_faces: HashMap<i64, HashSet<String>> = HashMap::new();
        // A merge or manual tag can leave someone twice in one video; it counts once.
        let mut seen: HashSet<(i64, String)> = HashSet::new();
        let mut stmt = db.prepare(
            "SELECT p.id, p.name, p.hidden, p.cover, a.fingerprint, a.n, a.faces, a.quality
             FROM people p LEFT JOIN appearances a ON a.person_id = p.id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            let name: Option<String> = r.get(1)?;
            let hidden = r.get::<_, i64>(2)? != 0;
            let custom_cover: Option<String> = r.get(3)?;
            if let Some(c) = custom_cover.filter(|c| !c.is_empty()) {
                chosen_cover.entry(id).or_insert(c);
            }
            let p = people.entry(id).or_insert_with(|| Person {
                id,
                name,
                hidden,
                videos: 0,
                faces: 0,
                cover: String::new(),
                tags: Vec::new(),
            });
            let Some(fp): Option<String> = r.get(4)? else { continue };
            if !library.contains(&fp) {
                continue;
            }
            let n: i64 = r.get(5)?;
            let faces: i64 = r.get(6)?;
            let quality: f64 = r.get(7)?;
            if seen.insert((id, fp.clone())) {
                p.videos += 1;
            }
            p.faces += faces.max(0) as usize;
            if n >= 0 {
                let fname = face_name(&fp, n as usize);
                valid_faces.entry(id).or_default().insert(fname.clone());
                if quality > *cover_quality.get(&id).unwrap_or(&f64::MIN) {
                    cover_quality.insert(id, quality);
                    p.cover = fname;
                }
            }
        }
        if !all_tags.is_empty() {
            let mut pt_stmt = db.prepare("SELECT person_id, tag_id FROM person_tags")?;
            let mut pt_rows = pt_stmt.query([])?;
            while let Some(r) = pt_rows.next()? {
                let person_id: i64 = r.get(0)?;
                let tag_id: i64 = r.get(1)?;
                if let (Some(p), Some(tag)) = (people.get_mut(&person_id), all_tags.get(&tag_id)) {
                    p.tags.push(tag.clone());
                }
            }
        }
        for p in people.values_mut() {
            p.tags.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.id.cmp(&b.id)));
        }
        for (id, chosen) in chosen_cover {
            if valid_faces.get(&id).is_some_and(|set| set.contains(&chosen)) {
                if let Some(p) = people.get_mut(&id) {
                    p.cover = chosen;
                }
            }
        }
        let mut out: Vec<Person> = people.into_values().filter(|p| p.videos > 0 || p.name.is_some() || !p.tags.is_empty()).collect();
        out.sort_by(|a, b| b.videos.cmp(&a.videos).then(b.faces.cmp(&a.faces)).then(a.id.cmp(&b.id)));
        Ok(out)
    }

    pub fn person(&self, shared: &Shared, id: i64) -> Result<Option<Person>> {
        Ok(self.people(shared)?.into_iter().find(|p| p.id == id))
    }

    /// Everyone else, the most alike first: the average similarity between this person's
    /// appearances and theirs, the same measure that groups appearances into people.
    /// Likely names for a person, from the file and folder names of the videos they're in.
    pub fn name_suggestions(&self, shared: &Shared, id: i64) -> Result<Vec<NameSuggestion>> {
        let paths: Vec<String> = self
            .appearances(shared, id)?
            .into_iter()
            .map(|a| a.video.path.unwrap_or(a.video.filename))
            .collect();
        let names: Vec<String> = paths
            .iter()
            .map(|p| {
                let path = Path::new(p);
                let file = path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
                let folder = path.parent().and_then(|d| d.file_name()).map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
                format!("{file}\n{folder}")
            })
            .collect();
        // Words in more than 5% of all file names belong to sites and series, not to one person.
        let common: HashSet<String> = {
            let db = shared.db();
            let mut stmt = db.prepare("SELECT filename FROM videos")?;
            let all: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let mut df: HashMap<String, usize> = HashMap::new();
            for f in &all {
                for w in name_words(f).into_iter().collect::<HashSet<_>>() {
                    *df.entry(w).or_default() += 1;
                }
            }
            let limit = (all.len() / 20).max(20);
            df.into_iter().filter(|(_, c)| *c > limit).map(|(w, _)| w).collect()
        };
        Ok(suggest_names(&names, &common))
    }

    pub fn similar_people(&self, shared: &Shared, id: i64) -> Result<Vec<SimilarPerson>> {
        let scores: HashMap<i64, f32> = {
            let known = lock(&self.known);
            let mine: Vec<usize> = (0..known.ids.len()).filter(|&k| known.people[k] == id).collect();
            let mut sums: HashMap<i64, (f32, usize)> = HashMap::new();
            for (j, other) in known.people.iter().enumerate() {
                if *other == id {
                    continue;
                }
                let theirs = &known.vectors[j * DIM..(j + 1) * DIM];
                let e = sums.entry(*other).or_insert((0.0, 0));
                for &k in &mine {
                    e.0 += dot(&known.vectors[k * DIM..(k + 1) * DIM], theirs);
                    e.1 += 1;
                }
            }
            sums.into_iter().filter(|(_, (_, n))| *n > 0).map(|(p, (sum, n))| (p, sum / n as f32)).collect()
        };
        let mut out: Vec<SimilarPerson> = self
            .people(shared)?
            .into_iter()
            .filter_map(|p| scores.get(&p.id).map(|&similarity| SimilarPerson { person: p, similarity }))
            .collect();
        out.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
        Ok(out)
    }

    /// Everyone you've named (not hidden), each with their watched count, total length, last watch,
    /// top label, a few thumbnails and what to play next. One pass over all their videos.
    pub fn summaries(&self, shared: &Shared) -> Result<Vec<PersonSummary>> {
        let people: Vec<Person> = self.people(shared)?.into_iter().filter(|p| p.name.is_some() && !p.hidden).collect();
        if people.is_empty() {
            return Ok(Vec::new());
        }
        // Each person's videos, the most screen time first: (fingerprint, faces, when they appear).
        let mut theirs: HashMap<i64, Vec<(String, i64, f64)>> = HashMap::new();
        {
            let db = lock(&self.db);
            let mut stmt = db.prepare("SELECT person_id, fingerprint, faces, at_s FROM appearances ORDER BY faces DESC")?;
            let wanted: HashSet<i64> = people.iter().map(|p| p.id).collect();
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, f64>(3)?)))?;
            for row in rows {
                let (person, fp, faces, at) = row?;
                if wanted.contains(&person) {
                    let list = theirs.entry(person).or_default();
                    // Someone found twice in a video counts it once.
                    if !list.iter().any(|(f, ..)| *f == fp) {
                        list.push((fp, faces, at));
                    }
                }
            }
        }
        let fps: Vec<String> = theirs.values().flatten().map(|(fp, ..)| fp.clone()).collect::<HashSet<_>>().into_iter().collect();
        let mut videos: HashMap<String, LibraryVideo> = HashMap::new();
        for chunk in fps.chunks(500) {
            let marks = vec!["?"; chunk.len()].join(",");
            let params: Vec<&dyn ToSql> = chunk.iter().map(|f| f as &dyn ToSql).collect();
            for v in load_videos(&shared.db(), &shared.thumbs_dir, &format!("v.fingerprint IN ({marks})"), &params, "")? {
                videos.insert(v.fingerprint.clone(), v);
            }
        }
        Ok(people
            .into_iter()
            .map(|person| {
                let list: Vec<(&LibraryVideo, f64)> = theirs
                    .get(&person.id)
                    .map(|l| l.iter().filter_map(|(fp, _, at)| videos.get(fp).map(|v| (v, *at))).collect())
                    .unwrap_or_default();
                let mut tags: HashMap<i64, (Tag, usize)> = HashMap::new();
                for (v, _) in &list {
                    for t in &v.tags {
                        tags.entry(t.id).or_insert_with(|| (t.clone(), 0)).1 += 1;
                    }
                }
                PersonSummary {
                    watched: list.iter().filter(|(v, _)| v.is_watched).count(),
                    total_seconds: list.iter().map(|(v, _)| v.duration_s.unwrap_or(0.0)).sum(),
                    last_watched_at: list.iter().filter_map(|(v, _)| v.last_watched_at.clone()).max(),
                    top_label: tags.into_values().max_by(|a, b| a.1.cmp(&b.1).then(b.0.name.cmp(&a.0.name))).map(|(t, _)| t),
                    thumbs: list.iter().filter(|(v, _)| v.thumb.is_some()).take(4).map(|(v, _)| v.fingerprint.clone()).collect(),
                    next: list.iter().find(|(v, _)| !v.is_watched && v.online).map(|(v, at)| NextUp { video: (*v).clone(), at_s: *at }),
                    person,
                }
            })
            .collect())
    }

    /// The videos a person is in, each once, with their clearest face there and when it appears.
    pub fn appearances(&self, shared: &Shared, person: i64) -> Result<Vec<Appearance>> {
        let rows: Vec<(i64, String, i64, i64, f64)> = {
            let db = lock(&self.db);
            let mut stmt = db.prepare("SELECT id, fingerprint, n, faces, at_s FROM appearances WHERE person_id = ? ORDER BY n >= 0 DESC, quality DESC")?;
            let rows = stmt
                .query_map([person], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
                .collect::<rusqlite::Result<_>>()?;
            rows
        };
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let marks = vec!["?"; rows.len()].join(",");
        let params: Vec<&dyn ToSql> = rows.iter().map(|r| &r.1 as &dyn ToSql).collect();
        let videos = load_videos(&shared.db(), &shared.thumbs_dir, &format!("v.fingerprint IN ({marks})"), &params, "")?;
        let by_fp: HashMap<String, LibraryVideo> = videos.into_iter().map(|v| (v.fingerprint.clone(), v)).collect();
        // Someone can be found twice in one video (two groups of faces that a merge or a name put
        // together, or a manual tag alongside a detected face); detected faces come clearest first.
        let mut seen = HashSet::new();
        Ok(rows
            .into_iter()
            .filter(|r| seen.insert(r.1.clone()))
            .filter_map(|(id, fp, n, faces, at_s)| {
                let face = if n >= 0 { face_name(&fp, n as usize) } else { String::new() };
                by_fp
                    .get(&fp)
                    .cloned()
                    .map(|video| Appearance { id, video, face, at_s, faces: faces.max(0) as usize })
            })
            .collect())
    }

    /// Who else appears in this person's videos, the most shared videos first. Hidden people are
    /// left out, and unnamed ones unless they're in at least `min_videos` videos.
    pub fn companions(&self, shared: &Shared, id: i64, limit: usize, min_videos: usize) -> Result<Vec<Companion>> {
        let together: HashMap<i64, usize> = {
            let db = lock(&self.db);
            let mut stmt = db.prepare(
                "SELECT b.person_id, COUNT(DISTINCT b.fingerprint) FROM appearances a
                 JOIN appearances b ON b.fingerprint = a.fingerprint AND b.person_id != a.person_id
                 WHERE a.person_id = ?1 GROUP BY b.person_id",
            )?;
            let rows = stmt.query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? as usize)))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let mut out: Vec<Companion> = self
            .people(shared)?
            .into_iter()
            .filter(|p| !p.hidden && (p.name.is_some() || p.videos >= min_videos))
            .filter_map(|p| together.get(&p.id).map(|&n| Companion { person: p, together: n }))
            .collect();
        out.sort_by(|a, b| b.together.cmp(&a.together).then(b.person.videos.cmp(&a.person.videos)));
        out.truncate(limit);
        Ok(out)
    }

    /// People in the videos you've watched, the most recently watched first. Hidden people are
    /// left out, and unnamed ones unless they're in at least `min_videos` videos (passers-by).
    pub fn recently_watched(&self, shared: &Shared, limit: usize, min_videos: usize) -> Result<Vec<RecentPerson>> {
        let watched: Vec<(String, String)> = {
            let db = shared.db();
            let mut stmt = db.prepare(
                "SELECT v.fingerprint, MAX(COALESCE(h.ended_at, h.started_at)) AS last
                 FROM watch_history h JOIN videos v ON v.id = h.video_id
                 GROUP BY v.id ORDER BY last DESC LIMIT 500",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        // Person -> (last watched, videos watched); the rows come newest first.
        let mut seen: HashMap<i64, (String, usize)> = HashMap::new();
        let mut order: Vec<i64> = Vec::new();
        {
            let db = lock(&self.db);
            let mut stmt = db.prepare("SELECT DISTINCT person_id FROM appearances WHERE fingerprint = ?")?;
            for (fp, last) in &watched {
                for person in stmt.query_map([fp], |r| r.get::<_, i64>(0))?.flatten() {
                    match seen.get_mut(&person) {
                        Some(e) => e.1 += 1,
                        None => {
                            seen.insert(person, (last.clone(), 1));
                            order.push(person);
                        }
                    }
                }
            }
        }
        let mut people: HashMap<i64, Person> = self.people(shared)?.into_iter().map(|p| (p.id, p)).collect();
        Ok(order
            .into_iter()
            .filter_map(|id| people.remove(&id).map(|p| (id, p)))
            .filter(|(_, p)| !p.hidden && (p.name.is_some() || p.videos >= min_videos))
            .take(limit)
            .map(|(id, person)| {
                let (last_watched_at, watched) = seen.remove(&id).expect("seen while ordering");
                RecentPerson { person, last_watched_at, watched }
            })
            .collect())
    }

    /// Videos added in the last `days` days, newest first, where the faces didn't match anyone you've
    /// named: nobody named appears, and at least one unnamed person is in it for more than a moment.
    pub fn unknown_faces(&self, shared: &Shared, days: i64, limit: usize) -> Result<Vec<UnknownFaces>> {
        let since = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
        let recent: Vec<String> = {
            let db = shared.db();
            let mut stmt = db.prepare("SELECT fingerprint FROM videos WHERE first_seen >= ?1 ORDER BY first_seen DESC")?;
            let rows = stmt.query_map([&since], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let done = lock(&self.done).clone();
        let mut picked: Vec<(String, Vec<VideoPerson>)> = Vec::new();
        {
            let db = lock(&self.db);
            let mut stmt = db.prepare(
                "SELECT p.id, p.name, p.hidden, a.n, a.at_s, a.faces FROM appearances a JOIN people p ON p.id = a.person_id
                 WHERE a.fingerprint = ?1 ORDER BY a.faces DESC",
            )?;
            for fp in recent.iter().filter(|fp| done.contains(*fp)) {
                let rows: Vec<(i64, Option<String>, bool, i64, f64, i64)> = stmt
                    .query_map([fp], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0, r.get(3)?, r.get(4)?, r.get(5)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                if rows.iter().any(|r| r.1.is_some()) {
                    continue;
                }
                let mut seen = HashSet::new();
                let people: Vec<VideoPerson> = rows
                    .into_iter()
                    .filter(|r| !r.2 && r.5 >= MIN_FACES_IN_VIDEO && seen.insert(r.0))
                    .map(|(id, name, _, n, at_s, _)| VideoPerson { person_id: id, name, face: face_name(fp, n as usize), at_s })
                    .collect();
                if !people.is_empty() {
                    picked.push((fp.clone(), people));
                    if picked.len() >= limit {
                        break;
                    }
                }
            }
        }
        if picked.is_empty() {
            return Ok(Vec::new());
        }
        let marks = vec!["?"; picked.len()].join(",");
        let params: Vec<&dyn ToSql> = picked.iter().map(|(fp, _)| fp as &dyn ToSql).collect();
        let mut videos: HashMap<String, LibraryVideo> = load_videos(&shared.db(), &shared.thumbs_dir, &format!("v.fingerprint IN ({marks})"), &params, "")?
            .into_iter()
            .map(|v| (v.fingerprint.clone(), v))
            .collect();
        Ok(picked.into_iter().filter_map(|(fp, people)| videos.remove(&fp).map(|video| UnknownFaces { video, people })).collect())
    }

    /// The people in one video (not hidden ones), named people first, then by how often they appear.
    pub fn in_video(&self, shared: &Shared, video_id: i64) -> Result<Vec<VideoPerson>> {
        let fp: String = shared.db().query_row("SELECT fingerprint FROM videos WHERE id = ?", [video_id], |r| r.get(0))?;
        let db = lock(&self.db);
        let mut stmt = db.prepare(
            "SELECT p.id, p.name, a.n, a.at_s, p.cover,
                    (SELECT b.fingerprint || ':' || b.n FROM appearances b WHERE b.person_id = p.id AND b.n >= 0 ORDER BY b.quality DESC LIMIT 1)
             FROM appearances a JOIN people p ON p.id = a.person_id
             WHERE a.fingerprint = ?1 AND p.hidden = 0
             ORDER BY p.name IS NULL, a.n >= 0 DESC, a.faces DESC",
        )?;
        let rows = stmt
            .query_map([&fp], |r| {
                let n: i64 = r.get(2)?;
                let custom_cover: Option<String> = r.get(4)?;
                let fallback: Option<String> = r.get(5)?;
                let face = if n >= 0 {
                    face_name(&fp, n as usize)
                } else {
                    custom_cover
                        .filter(|c| !c.is_empty())
                        .or_else(|| {
                            fallback.and_then(|s| {
                                let (bfp, bn) = s.split_once(':')?;
                                Some(face_name(bfp, bn.parse().ok()?))
                            })
                        })
                        .unwrap_or_default()
                };
                Ok(VideoPerson { person_id: r.get(0)?, name: r.get(1)?, face, at_s: r.get(3)? })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // After a merge or manual tag someone can appear twice in a video; show them once.
        let mut seen = HashSet::new();
        Ok(rows.into_iter().filter(|p| seen.insert(p.person_id)).collect())
    }

    /// Create a named person (or return the existing one with that name, un-hiding them).
    pub fn create_person(&self, shared: &Shared, name: &str) -> Result<Person> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::msg("Name cannot be empty"));
        }
        let id = {
            let db = lock(&self.db);
            let existing: Option<i64> = db
                .query_row("SELECT id FROM people WHERE name = ?1 COLLATE NOCASE LIMIT 1", [name], |r| r.get(0))
                .optional()?;
            match existing {
                Some(id) => {
                    db.execute("UPDATE people SET hidden = 0 WHERE id = ?1", [id])?;
                    id
                }
                None => {
                    db.execute("INSERT INTO people(name) VALUES (?1)", [name])?;
                    db.last_insert_rowid()
                }
            }
        };
        self.person(shared, id)?
            .ok_or_else(|| Error::msg("Failed to load created person"))
    }

    /// Tag `person_ids` on `video_ids`, even when no face was detected in the video.
    pub fn add_to_videos(&self, shared: &Shared, video_ids: &[i64], person_ids: &[i64]) -> Result<()> {
        if video_ids.is_empty() || person_ids.is_empty() {
            return Ok(());
        }
        let fps: Vec<String> = {
            let db = shared.db();
            let mut out = Vec::with_capacity(video_ids.len());
            for chunk in video_ids.chunks(500) {
                let marks = vec!["?"; chunk.len()].join(",");
                let params: Vec<&dyn ToSql> = chunk.iter().map(|id| id as &dyn ToSql).collect();
                let mut stmt = db.prepare(&format!("SELECT fingerprint FROM videos WHERE id IN ({marks})"))?;
                let rows = stmt.query_map(params.as_slice(), |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
                out.extend(rows);
            }
            out
        };
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        for &person_id in person_ids {
            tx.execute("UPDATE people SET hidden = 0 WHERE id = ?1", [person_id])?;
            for fp in &fps {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM appearances WHERE fingerprint = ?1 AND person_id = ?2)",
                    params![fp, person_id],
                    |r| r.get(0),
                )?;
                if !exists {
                    tx.execute(
                        "INSERT OR IGNORE INTO appearances(fingerprint, n, person_id, embedding, faces, at_s, quality)
                         VALUES (?1, ?2, ?3, X'', 0, 0.0, 0.0)",
                        params![fp, -person_id, person_id],
                    )?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Remove `person_ids` from `video_ids`. Manual tags are deleted; detected face appearances are
    /// split off into their own unnamed person so their face vectors aren't lost.
    pub fn remove_from_videos(&self, shared: &Shared, video_ids: &[i64], person_ids: &[i64]) -> Result<()> {
        if video_ids.is_empty() || person_ids.is_empty() {
            return Ok(());
        }
        let fps: Vec<String> = {
            let db = shared.db();
            let mut out = Vec::with_capacity(video_ids.len());
            for chunk in video_ids.chunks(500) {
                let marks = vec!["?"; chunk.len()].join(",");
                let params: Vec<&dyn ToSql> = chunk.iter().map(|id| id as &dyn ToSql).collect();
                let mut stmt = db.prepare(&format!("SELECT fingerprint FROM videos WHERE id IN ({marks})"))?;
                let rows = stmt.query_map(params.as_slice(), |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
                out.extend(rows);
            }
            out
        };
        let mut known = lock(&self.known);
        let known = &mut *known;
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        for &person_id in person_ids {
            for fp in &fps {
                tx.execute(
                    "DELETE FROM appearances WHERE person_id = ?1 AND fingerprint = ?2 AND n < 0",
                    params![person_id, fp],
                )?;
                let detected: Vec<i64> = {
                    let mut stmt = tx.prepare("SELECT id FROM appearances WHERE person_id = ?1 AND fingerprint = ?2 AND n >= 0")?;
                    let rows = stmt.query_map(params![person_id, fp], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
                    rows
                };
                if !detected.is_empty() {
                    tx.execute("INSERT INTO people DEFAULT VALUES", [])?;
                    let new_person = tx.last_insert_rowid();
                    tx.execute(
                        "UPDATE appearances SET person_id = ?1 WHERE person_id = ?2 AND fingerprint = ?3 AND n >= 0",
                        params![new_person, person_id, fp],
                    )?;
                    for (id, p) in known.ids.iter().zip(known.people.iter_mut()) {
                        if detected.contains(id) {
                            *p = new_person;
                        }
                    }
                }
            }
            tx.execute(
                "DELETE FROM people WHERE id = ?1 AND name IS NULL
                 AND NOT EXISTS (SELECT 1 FROM appearances WHERE person_id = ?1)
                 AND NOT EXISTS (SELECT 1 FROM person_tags WHERE person_id = ?1)",
                [person_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn rename(&self, id: i64, name: Option<String>) -> Result<()> {
        let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
        lock(&self.db).execute("UPDATE people SET name = ?1 WHERE id = ?2", params![name, id])?;
        Ok(())
    }

    pub fn set_cover(&self, id: i64, cover: Option<String>) -> Result<()> {
        let cover = cover.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
        lock(&self.db).execute("UPDATE people SET cover = ?1 WHERE id = ?2", params![cover, id])?;
        Ok(())
    }

    pub fn set_hidden(&self, id: i64, hidden: bool) -> Result<()> {
        lock(&self.db).execute("UPDATE people SET hidden = ?1 WHERE id = ?2", params![hidden as i64, id])?;
        Ok(())
    }

    /// Fold `others` into `into`; `into` keeps its name, or takes the first of theirs if it has none.
    pub fn merge(&self, into: i64, others: &[i64]) -> Result<()> {
        let mut known = lock(&self.known);
        let known = &mut *known;
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        let has_name: bool = tx
            .query_row("SELECT name IS NOT NULL FROM people WHERE id = ?", [into], |r| r.get(0))
            .optional()?
            .ok_or_else(|| Error::msg("That person no longer exists"))?;
        for &other in others.iter().filter(|&&o| o != into) {
            if !has_name {
                tx.execute(
                    "UPDATE people SET name = (SELECT name FROM people WHERE id = ?1) WHERE id = ?2 AND name IS NULL",
                    params![other, into],
                )?;
            }
            tx.execute(
                "DELETE FROM appearances WHERE person_id = ?2 AND n < 0
                 AND fingerprint IN (SELECT fingerprint FROM appearances WHERE person_id = ?1)",
                params![into, other],
            )?;
            tx.execute("UPDATE appearances SET person_id = ?1, n = -?1 WHERE person_id = ?2 AND n < 0", params![into, other])?;
            tx.execute("UPDATE appearances SET person_id = ?1 WHERE person_id = ?2", params![into, other])?;
            tx.execute(
                "INSERT OR IGNORE INTO person_tags(person_id, tag_id) SELECT ?1, tag_id FROM person_tags WHERE person_id = ?2",
                params![into, other],
            )?;
            tx.execute("DELETE FROM people WHERE id = ?", [other])?;
            for p in known.people.iter_mut().filter(|p| **p == other) {
                *p = into;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// "Not this person": they're taken out of that video (every appearance of them there), which
    /// becomes a person of its own (or simply removed if it was only a manual tag).
    pub fn split_off(&self, appearance: i64) -> Result<i64> {
        let mut known = lock(&self.known);
        let known = &mut *known;
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        let (old, fp): (i64, String) =
            tx.query_row("SELECT person_id, fingerprint FROM appearances WHERE id = ?", [appearance], |r| Ok((r.get(0)?, r.get(1)?)))?;
        tx.execute("DELETE FROM appearances WHERE person_id = ?1 AND fingerprint = ?2 AND n < 0", params![old, fp])?;
        let moved: Vec<i64> = {
            let mut stmt = tx.prepare("SELECT id FROM appearances WHERE person_id = ?1 AND fingerprint = ?2 AND n >= 0")?;
            let rows = stmt.query_map(params![old, fp], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let new = if moved.is_empty() {
            0
        } else {
            tx.execute("INSERT INTO people DEFAULT VALUES", [])?;
            let new = tx.last_insert_rowid();
            tx.execute("UPDATE appearances SET person_id = ?1 WHERE person_id = ?2 AND fingerprint = ?3 AND n >= 0", params![new, old, fp])?;
            new
        };
        tx.execute(
            "DELETE FROM people WHERE id = ?1 AND name IS NULL
             AND NOT EXISTS (SELECT 1 FROM appearances WHERE person_id = ?1)
             AND NOT EXISTS (SELECT 1 FROM person_tags WHERE person_id = ?1)",
            [old],
        )?;
        tx.commit()?;
        for (id, person) in known.ids.iter().zip(known.people.iter_mut()) {
            if moved.contains(id) {
                *person = new;
            }
        }
        Ok(new)
    }

    /// Assign labels (`tag_ids`) directly to people (`person_ids`).
    pub fn add_tags(&self, person_ids: &[i64], tag_ids: &[i64]) -> Result<()> {
        if person_ids.is_empty() || tag_ids.is_empty() {
            return Ok(());
        }
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        for &p in person_ids {
            for &t in tag_ids {
                tx.execute("INSERT OR IGNORE INTO person_tags(person_id, tag_id) VALUES (?1, ?2)", params![p, t])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Remove labels (`tag_ids`) from people (`person_ids`).
    pub fn remove_tags(&self, person_ids: &[i64], tag_ids: &[i64]) -> Result<()> {
        if person_ids.is_empty() || tag_ids.is_empty() {
            return Ok(());
        }
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        for &p in person_ids {
            for &t in tag_ids {
                tx.execute("DELETE FROM person_tags WHERE person_id = ?1 AND tag_id = ?2", params![p, t])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// How many non-hidden people carry each label (`tag_id` -> count).
    pub fn tag_counts(&self) -> Result<HashMap<i64, i64>> {
        let db = lock(&self.db);
        let mut stmt = db.prepare(
            "SELECT pt.tag_id, COUNT(DISTINCT pt.person_id)
             FROM person_tags pt JOIN people p ON p.id = pt.person_id
             WHERE p.hidden = 0
             GROUP BY pt.tag_id",
        )?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Non-hidden people who have `tag_id` assigned to their profile.
    pub fn people_by_tag(&self, shared: &Shared, tag_id: i64) -> Result<Vec<Person>> {
        Ok(self
            .people(shared)?
            .into_iter()
            .filter(|p| !p.hidden && p.tags.iter().any(|t| t.id == tag_id))
            .collect())
    }

    /// Remove a deleted label from every person's profile.
    pub fn remove_tag_everywhere(&self, tag_id: i64) -> Result<()> {
        lock(&self.db).execute("DELETE FROM person_tags WHERE tag_id = ?1", [tag_id])?;
        Ok(())
    }

    /// Move every person's assignment of `source` label onto `target` label.
    pub fn merge_tag(&self, source: i64, target: i64) -> Result<()> {
        if source == target {
            return Ok(());
        }
        let mut db = lock(&self.db);
        let tx = db.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO person_tags(person_id, tag_id) SELECT person_id, ?2 FROM person_tags WHERE tag_id = ?1",
            params![source, target],
        )?;
        tx.execute("DELETE FROM person_tags WHERE tag_id = ?1", [source])?;
        tx.commit()?;
        Ok(())
    }
}

fn load_known(db: &Connection) -> Result<Known> {
    let mut known = Known { ids: Vec::new(), people: Vec::new(), fingerprints: Vec::new(), vectors: Vec::new() };
    let mut stmt = db.prepare("SELECT id, person_id, fingerprint, embedding FROM appearances")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let v = from_bytes(&r.get::<_, Vec<u8>>(3)?);
        if v.len() == DIM {
            known.ids.push(r.get(0)?);
            known.people.push(r.get(1)?);
            known.fingerprints.push(r.get(2)?);
            known.vectors.extend_from_slice(&v);
        }
    }
    Ok(known)
}

/// The person whose appearances `vector` matches best on average, if that's close enough.
fn best_person(known: &Known, vector: &[f32], exclude: &HashSet<i64>) -> Option<i64> {
    let mut sums: HashMap<i64, (f32, usize)> = HashMap::new();
    for (k, person) in known.people.iter().enumerate() {
        if exclude.contains(person) {
            continue;
        }
        let e = sums.entry(*person).or_insert((0.0, 0));
        e.0 += dot(&known.vectors[k * DIM..(k + 1) * DIM], vector);
        e.1 += 1;
    }
    sums.into_iter()
        .map(|(p, (sum, n))| (p, sum / n as f32))
        .filter(|(_, avg)| *avg >= SAME_PERSON)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(p, _)| p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(i: usize, j: usize, mix: f32) -> Vec<f32> {
        let mut v = vec![0f32; DIM];
        v[i] = 1.0;
        v[j] = mix;
        normalized(v)
    }

    /// End to end on a real library (`CINEDEX_TEST_LIBRARY`, a copy of a library database) with the
    /// models from `CINEDEX_FACE_DIR` (det_10g.onnx and w600k_r50.onnx).
    #[test]
    #[ignore]
    fn finds_people_in_a_real_library() {
        let (Some(models), Some(library)) = (std::env::var_os("CINEDEX_FACE_DIR"), std::env::var_os("CINEDEX_TEST_LIBRARY")) else {
            return;
        };
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("faces")).unwrap();
        for f in ["det_10g.onnx", "w600k_r50.onnx"] {
            std::fs::copy(PathBuf::from(&models).join(f), data.path().join("faces").join(f)).unwrap();
        }
        let db = tempfile::NamedTempFile::new().unwrap();
        std::fs::copy(&library, db.path()).unwrap();
        let shared = Arc::new(Shared::new(crate::db::open(db.path()).unwrap(), thumbs.path().to_path_buf()));
        let faces = Faces::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        assert_eq!(faces.status().model, "ready");
        faces.set_enabled(&shared, true).unwrap();
        let started = Instant::now();
        while faces.status().indexed < 6 {
            assert!(started.elapsed() < Duration::from_secs(300), "indexing stalled: {:?}", faces.status().error);
            std::thread::sleep(Duration::from_millis(200));
        }
        faces.set_enabled(&shared, false).unwrap();
        let s = faces.status();
        let people = faces.people(&shared).unwrap();
        let appearances: usize = people.iter().map(|p| p.videos).sum();
        println!(
            "{} videos in {:?} · gpu {:?} · {:.1} s/video · {} people, {} appearances",
            s.indexed,
            started.elapsed(),
            s.gpu,
            s.seconds_per_video.unwrap_or(0.0),
            people.len(),
            appearances
        );
        assert!(s.error.is_none(), "{:?}", s.error);
        assert!(people.iter().all(|p| thumbs.path().join(&p.cover).exists()), "every person has a face picture");
    }

    #[test]
    fn suggests_names_shared_by_file_names() {
        let names: Vec<String> = [
            "skye-blue-bbc2_2160p.mp4\nskye-blue",
            "EPORNER.COM - [ICBy6CQppGX] Whats For Dessert - Skye Blue.mp4\nskye-blue",
            "blacked_skye_blue.mp4\nvixen",
            "160928_2160p.mp4\nskye-blue",
            "skye blue, manuel ferrera.mp4\nvixen",
        ]
        .map(String::from)
        .to_vec();
        let common: HashSet<String> = ["eporner".to_string()].into();
        let s = suggest_names(&names, &common);
        assert_eq!(s[0], NameSuggestion { name: "Skye Blue".into(), videos: 5, of: 5 });
        assert!(s.iter().all(|x| !x.name.to_lowercase().contains("eporner")), "{s:?}");
        assert!(suggest_names(&["a.mp4".into(), "b.mp4".into()], &HashSet::new()).is_empty());
    }

    #[test]
    fn appearances_join_people_and_user_edits_stick() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        for fp in ["v1", "v2", "v3", "v4"] {
            crate::library::upsert_video(&shared.db(), fp, 1, None, &format!("D:\\{fp}.mkv"), fp).unwrap();
        }
        let faces = Faces::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        // Video 1 has persons A and B; video 2 has A again; video 3 has someone new.
        faces.file("v1", vec![(0, unit(0, 1, 0.1), 5, 10.0, 1.0), (1, unit(2, 3, 0.1), 2, 20.0, 1.0)]).unwrap();
        faces.file("v2", vec![(0, unit(0, 1, 0.3), 4, 30.0, 2.0)]).unwrap();
        faces.file("v3", vec![(0, unit(4, 5, 0.0), 1, 5.0, 1.0)]).unwrap();

        let people = faces.people(&shared).unwrap();
        assert_eq!(people.len(), 3);
        assert_eq!((people[0].videos, people[0].faces), (2, 9), "A is in two videos");
        assert_eq!(people[0].cover, "v2-f0.jpg", "the clearest face is the cover");
        let a = people[0].id;
        faces.set_cover(a, Some("v1-f0.jpg".into())).unwrap();
        assert_eq!(faces.person(&shared, a).unwrap().unwrap().cover, "v1-f0.jpg", "custom cover overrides quality");
        faces.set_cover(a, None).unwrap();
        assert_eq!(faces.person(&shared, a).unwrap().unwrap().cover, "v2-f0.jpg", "clearing custom cover restores clearest face");
        let with_a = faces.companions(&shared, a, 10, 1).unwrap();
        assert_eq!(with_a.iter().map(|c| (c.person.cover.as_str(), c.together)).collect::<Vec<_>>(), [("v1-f1.jpg", 1)], "B shares v1");

        faces.rename(a, Some("  Alice ".into())).unwrap();
        let b = people.iter().find(|p| p.cover == "v1-f1.jpg").unwrap().id;
        faces.merge(a, &[b]).unwrap();
        let people = faces.people(&shared).unwrap();
        assert_eq!(people.len(), 2);
        {
            let db = shared.db();
            for (fp, at) in [("v1", "2026-01-01T10:00:00Z"), ("v2", "2026-01-02T10:00:00Z")] {
                db.execute(
                    "INSERT INTO watch_history(video_id, started_at) SELECT id, ?2 FROM videos WHERE fingerprint = ?1",
                    params![fp, at],
                )
                .unwrap();
            }
        }
        assert!(faces.companions(&shared, a, 10, 1).unwrap().is_empty(), "Alice is alone in her videos");
        assert!(faces.unknown_faces(&shared, 30, 10).unwrap().is_empty(), "named or passers-by only");
        faces.file("v4", vec![(0, unit(7, 8, 0.0), 6, 12.0, 1.0)]).unwrap();
        let unknown = faces.unknown_faces(&shared, 30, 10).unwrap();
        assert_eq!(unknown.iter().map(|u| u.video.fingerprint.as_str()).collect::<Vec<_>>(), ["v4"]);
        let recent = faces.recently_watched(&shared, 10, 1).unwrap();
        assert_eq!(recent[0].person.id, a);
        assert_eq!((recent[0].last_watched_at.as_str(), recent[0].watched), ("2026-01-02T10:00:00Z", 2));
        assert!(recent.iter().all(|r| r.person.cover != "v3-f0.jpg"), "never watched");
        let alike = faces.similar_people(&shared, a).unwrap();
        assert_eq!(alike.len(), 2, "everyone but Alice: the strangers in v3 and v4");
        assert!(alike.iter().all(|x| x.similarity < 0.5), "neither stranger is much like her");
        assert_eq!((people[0].name.as_deref(), people[0].videos), (Some("Alice"), 2));

        let sums = faces.summaries(&shared).unwrap();
        assert_eq!(sums.len(), 1, "only named people");
        assert_eq!((sums[0].person.id, sums[0].watched), (a, 0));
        let apps = faces.appearances(&shared, a).unwrap();
        assert_eq!(apps.len(), 2, "v1 holds two appearances of Alice but is listed once");
        let v1 = shared.db().query_row("SELECT id FROM videos WHERE fingerprint = 'v1'", [], |r| r.get(0)).unwrap();
        let in_v1 = faces.in_video(&shared, v1).unwrap();
        assert_eq!(in_v1.len(), 1, "two appearances of Alice in v1 show once");
        assert_eq!(in_v1[0].name.as_deref(), Some("Alice"));
        let wrong = apps.iter().find(|x| x.face.starts_with("v1-")).unwrap().id;
        faces.split_off(wrong).unwrap();
        let left = faces.appearances(&shared, a).unwrap();
        assert_eq!(left.iter().map(|x| x.face.as_str()).collect::<Vec<_>>(), ["v2-f0.jpg"], "both v1 appearances moved out");
        assert_eq!(faces.people(&shared).unwrap().len(), 4, "Alice, the split-off v1, and the two strangers");

        // Manual tagging works even on videos with no detected face (or before a face is found).
        let v3 = shared.db().query_row("SELECT id FROM videos WHERE fingerprint = 'v3'", [], |r| r.get(0)).unwrap();
        let cara = faces.create_person(&shared, "Cara").unwrap();
        assert_eq!((cara.name.as_deref(), cara.videos, cara.cover.as_str()), (Some("Cara"), 0, ""));
        faces.add_to_videos(&shared, &[v3], &[a, cara.id]).unwrap();
        let in_v3 = faces.in_video(&shared, v3).unwrap();
        assert!(in_v3.iter().any(|p| p.person_id == a && p.face == "v2-f0.jpg"), "Alice uses her clearest face from v2");
        assert!(in_v3.iter().any(|p| p.person_id == cara.id && p.face.is_empty()), "Cara has no detected face crop yet");
        faces.remove_from_videos(&shared, &[v3], &[cara.id]).unwrap();
        assert!(!faces.in_video(&shared, v3).unwrap().iter().any(|p| p.person_id == cara.id));
    }

    #[test]
    fn faces_start_pause_stop_and_idle_breakdown() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        for fp in ["v_missing", "v_offline", "v_failed"] {
            let id = crate::library::upsert_video(&shared.db(), fp, 1, None, &format!("D:\\{fp}.mkv"), fp).unwrap();
            shared.db().execute("UPDATE videos SET duration_s = 120.0 WHERE id = ?1", [id]).unwrap();
        }
        let faces = Faces::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        assert_eq!(faces.status().state, IndexState::Stopped);

        faces.start_indexing(&shared).unwrap();
        assert_eq!(faces.status().state, IndexState::Running);
        assert!(faces.status().enabled);

        lock(&faces.failed).insert("v_failed".into());
        let mut skipped = Skipped {
            offline: HashSet::from(["v_offline".to_string()]),
            missing: HashSet::from(["v_missing".to_string()]),
        };
        faces.finish_idle_pass(&shared, &mut skipped);
        let s = faces.status();
        assert_eq!((s.total, s.indexed, s.offline, s.missing, s.failed), (3, 0, 1, 1, 1));

        faces.pause_indexing(&shared).unwrap();
        assert_eq!(faces.status().state, IndexState::Paused);
        assert!(!faces.status().enabled);

        faces.stop_indexing(&shared).unwrap();
        let s = faces.status();
        assert_eq!(s.state, IndexState::Stopped);
        assert!(!s.enabled);
        assert_eq!((s.offline, s.missing, s.failed), (0, 0, 0));
        assert!(lock(&faces.failed).is_empty());
    }

    #[test]
    fn person_tags_assign_merge_and_sync() {
        let data = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let shared = Arc::new(Shared::new(crate::db::open_in_memory().unwrap(), thumbs.path().to_path_buf()));
        {
            let db = shared.db();
            db.execute("INSERT INTO tags(id, name, color) VALUES (1, 'Cinematic', '#8b5cf6')", []).unwrap();
            db.execute("INSERT INTO tags(id, name, color) VALUES (2, 'Action', '#ef4444')", []).unwrap();
            db.execute("INSERT INTO tags(id, name, color) VALUES (3, 'Drama', '#3b82f6')", []).unwrap();
        }
        let faces = Faces::start(data.path(), shared.clone(), Box::new(|_| {})).unwrap();
        let alice = faces.create_person(&shared, "Alice").unwrap();
        let bob = faces.create_person(&shared, "Bob").unwrap();

        faces.add_tags(&[alice.id], &[1, 2]).unwrap();
        faces.add_tags(&[bob.id], &[3]).unwrap();

        let loaded = faces.person(&shared, alice.id).unwrap().unwrap();
        assert_eq!(
            loaded.tags.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
            vec!["Action", "Cinematic"],
            "tags come back sorted alphabetically"
        );
        assert_eq!(faces.people_by_tag(&shared, 1).unwrap().len(), 1);
        let counts = faces.tag_counts().unwrap();
        assert_eq!((counts.get(&1), counts.get(&2), counts.get(&3)), (Some(&1), Some(&1), Some(&1)));

        // Merging Bob into Alice keeps all of Bob's labels on Alice.
        faces.merge(alice.id, &[bob.id]).unwrap();
        let merged = faces.person(&shared, alice.id).unwrap().unwrap();
        assert_eq!(
            merged.tags.iter().map(|t| t.id).collect::<Vec<_>>(),
            vec![2, 1, 3],
            "Action (2), Cinematic (1), Drama (3)"
        );

        // Removing a label from a person works.
        faces.remove_tags(&[alice.id], &[2]).unwrap();
        assert_eq!(
            faces.person(&shared, alice.id).unwrap().unwrap().tags.iter().map(|t| t.id).collect::<Vec<_>>(),
            vec![1, 3]
        );

        // Merging label 3 into label 1 and deleting label 1 keep person_tags consistent.
        faces.merge_tag(3, 1).unwrap();
        assert_eq!(
            faces.person(&shared, alice.id).unwrap().unwrap().tags.iter().map(|t| t.id).collect::<Vec<_>>(),
            vec![1]
        );
        faces.remove_tag_everywhere(1).unwrap();
        assert!(faces.person(&shared, alice.id).unwrap().unwrap().tags.is_empty());
        assert!(faces.tag_counts().unwrap().is_empty());
    }
}
