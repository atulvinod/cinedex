//! Launch an external player and track playback position into `watch_history`.
mod mpv;
mod potplayer;
mod vlc;

use crate::error::{Error, Result};
use crate::library::now;
use crate::state::{get_setting, watched_threshold, Shared};
use crate::tools::{resolve, Tool};
use rusqlite::params;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const FLUSH_EVERY: Duration = Duration::from_secs(5);

pub struct PlayRequest {
    pub video_id: i64,
    pub path: PathBuf,
    pub start_s: f64,
    pub subtitle: Option<PathBuf>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryChanged {
    pub video_id: i64,
    pub finished: bool,
}

/// Accumulates position reports from a player and periodically persists them.
pub struct Session {
    shared: Arc<Shared>,
    app: AppHandle,
    history_id: i64,
    video_id: i64,
    threshold: f64,
    position: f64,
    duration: Option<f64>,
    crossed_threshold: bool,
    last_flush: Instant,
}

impl Session {
    pub fn report(&mut self, position: Option<f64>, duration: Option<f64>) {
        if let Some(d) = duration.filter(|d| *d > 0.0) {
            self.duration = Some(d);
        }
        if let Some(p) = position.filter(|p| *p >= 0.0) {
            self.position = p;
            if self.duration.is_some_and(|d| p / d >= self.threshold) {
                self.crossed_threshold = true;
            }
        }
        if self.last_flush.elapsed() >= FLUSH_EVERY {
            self.flush(false);
        }
    }

    fn flush(&mut self, finished: bool) {
        self.last_flush = Instant::now();
        {
            let db = self.shared.db();
            let _ = db.execute(
                "UPDATE watch_history SET position_s = ?1, duration_s = ?2, ended_at = ?3 WHERE id = ?4",
                params![self.position, self.duration, now(), self.history_id],
            );
            if let Some(d) = self.duration {
                let _ = db.execute(
                    "UPDATE videos SET duration_s = ?1 WHERE id = ?2 AND duration_s IS NULL",
                    params![d, self.video_id],
                );
            }
            if self.crossed_threshold {
                let _ = db.execute("UPDATE videos SET is_watched = 1 WHERE id = ?", [self.video_id]);
                // Watching it ticks it off today's watchlist.
                let _ = db.execute("UPDATE watchlist SET done = 1 WHERE video_id = ?", [self.video_id]);
            }
        }
        let _ = self.app.emit("history-changed", HistoryChanged { video_id: self.video_id, finished });
    }

    fn finish(mut self) {
        self.flush(true);
    }
}

#[derive(Clone, Copy)]
enum Player {
    PotPlayer,
    Mpv,
    Vlc,
}

impl Player {
    fn tool(self) -> Tool {
        match self {
            Player::PotPlayer => Tool::PotPlayer,
            Player::Mpv => Tool::Mpv,
            Player::Vlc => Tool::Vlc,
        }
    }
}

/// Order tried for "auto": PotPlayer first, VLC as its fallback, then mpv.
const AUTO_ORDER: [Player; 3] = [Player::PotPlayer, Player::Vlc, Player::Mpv];

enum Running {
    PotPlayer(potplayer::Handle),
    Mpv(mpv::Handle),
    Vlc(vlc::Handle),
}

pub fn launch(shared: Arc<Shared>, app: AppHandle, req: PlayRequest) -> Result<()> {
    let (player, exe, threshold) = {
        let db = shared.db();
        let preferred = get_setting(&db, "preferred_player").unwrap_or_else(|| "auto".into());
        // An explicit preference goes first; the rest follow in auto order.
        let first = AUTO_ORDER.into_iter().find(|p| p.tool().name() == preferred);
        let (player, exe) = first
            .into_iter()
            .chain(AUTO_ORDER)
            .find_map(|p| resolve(&db, p.tool()).map(|exe| (p, exe)))
            .ok_or_else(|| {
                Error::msg("No player found. Install PotPlayer, VLC or mpv, or set its path in Settings.")
            })?;
        (player, exe, watched_threshold(&db))
    };

    let history_id = {
        let db = shared.db();
        db.execute(
            "INSERT INTO watch_history(video_id, started_at, position_s) VALUES (?1, ?2, ?3)",
            params![req.video_id, now(), req.start_s],
        )?;
        db.last_insert_rowid()
    };

    let mut session = Session {
        shared,
        app: app.clone(),
        history_id,
        video_id: req.video_id,
        threshold,
        position: req.start_s,
        duration: None,
        crossed_threshold: false,
        last_flush: Instant::now(),
    };

    let running = match player {
        Player::PotPlayer => Running::PotPlayer(potplayer::spawn(&exe, &req)?),
        Player::Mpv => Running::Mpv(mpv::spawn(&exe, &req)?),
        Player::Vlc => Running::Vlc(vlc::spawn(&exe, &req)?),
    };
    let _ = app.emit("history-changed", HistoryChanged { video_id: req.video_id, finished: false });

    thread::Builder::new()
        .name("player-tracker".into())
        .spawn(move || {
            match running {
                Running::PotPlayer(h) => h.track(&mut session),
                Running::Mpv(h) => h.track(&mut session),
                Running::Vlc(h) => h.track(&mut session),
            }
            session.finish();
        })
        .map_err(Error::from)?;
    Ok(())
}
