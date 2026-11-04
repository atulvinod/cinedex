use crate::indexer::Indexer;
use rusqlite::{Connection, OptionalExtension};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

/// State shared between commands and background workers.
pub struct Shared {
    db: Mutex<Connection>,
    pub thumbs_dir: PathBuf,
}

impl Shared {
    pub fn new(conn: Connection, thumbs_dir: PathBuf) -> Self {
        Self { db: Mutex::new(conn), thumbs_dir }
    }

    pub fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|p| p.into_inner())
    }
}

pub struct AppState {
    pub shared: Arc<Shared>,
    pub indexer: Indexer,
    /// Automatic backups and pre-restore safety copies.
    pub backups_dir: PathBuf,
    pub visual: Arc<crate::visual::Visual>,
    pub faces: Arc<crate::faces::Faces>,
    /// Notices new videos in pinned folders while the app runs.
    pub watcher: crate::watcher::Watcher,
}

impl AppState {
    /// Indexing something in the background right now (visual search or faces), about to (waiting
    /// out the sign-in delay), or scanning folders that may turn up more to index.
    pub fn busy(&self) -> bool {
        self.visual.status().working
            || self.faces.status().working
            || self.indexer.status().active
            || !crate::autostart::indexing_wait().is_zero()
    }
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?", [key], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
        .filter(|v: &String| !v.is_empty())
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

pub fn watched_threshold(conn: &Connection) -> f64 {
    get_setting(conn, "watched_threshold")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v > 0.0 && *v <= 1.0)
        .unwrap_or(0.9)
}
