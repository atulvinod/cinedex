//! Everything the detail panel shows about one video.
use crate::error::Result;
use crate::library::{load_video, LibraryVideo};
use chrono::DateTime;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

/// Sessions listed in the panel; `plays` counts them all.
const RECENT_SESSIONS: usize = 5;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub started_at: String,
    /// How long the player was open, up to the video's length; 0 if it never closed properly.
    pub seconds: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VideoDetails {
    pub video: LibraryVideo,
    /// When Cinedex first saw the video (RFC 3339).
    pub first_seen: String,
    pub plays: i64,
    /// Most recent first.
    pub history: Vec<Session>,
    /// Other places the identical file is, that exist right now.
    pub copies: Vec<String>,
    /// Probably the same video in a different file (see `similar`).
    pub versions: Vec<LibraryVideo>,
    /// A subtitle linked by hand, loaded whenever the video is played.
    pub subtitle_link: Option<crate::sublinks::SubtitleLink>,
}

fn session_seconds(started: &str, ended: Option<&str>, cap: Option<f64>) -> i64 {
    let (Ok(start), Some(Ok(end))) = (DateTime::parse_from_rfc3339(started), ended.map(DateTime::parse_from_rfc3339)) else {
        return 0;
    };
    let secs = (end - start).num_seconds().max(0);
    cap.map_or(secs, |c| secs.min(c as i64))
}

pub fn load(conn: &Connection, thumbs_dir: &Path, id: i64, visual: Option<&crate::visual::Visual>) -> Result<Option<VideoDetails>> {
    let Some(video) = load_video(conn, thumbs_dir, id)? else { return Ok(None) };
    let first_seen: String = conn
        .query_row("SELECT first_seen FROM videos WHERE id = ?", [id], |r| r.get(0))
        .optional()?
        .unwrap_or_default();
    let plays: i64 = conn.query_row("SELECT COUNT(*) FROM watch_history WHERE video_id = ?", [id], |r| r.get(0))?;
    let history = {
        let mut stmt = conn.prepare(
            "SELECT started_at, ended_at FROM watch_history WHERE video_id = ? ORDER BY started_at DESC LIMIT ?",
        )?;
        let rows = stmt
            .query_map(rusqlite::params![id, RECENT_SESSIONS as i64], |r| {
                let started: String = r.get(0)?;
                let ended: Option<String> = r.get(1)?;
                Ok(Session { seconds: session_seconds(&started, ended.as_deref(), video.duration_s), started_at: started })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let copies = {
        let mut stmt = conn.prepare("SELECT path FROM video_files WHERE video_id = ? ORDER BY path")?;
        let paths: Vec<String> = stmt.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        paths
            .into_iter()
            .filter(|p| Some(p) != video.path.as_ref() && Path::new(p).exists())
            .collect()
    };
    let visual_matches = visual
        .and_then(|vis| vis.duplicate_of(&video.fingerprint).ok())
        .unwrap_or_default();
    let versions = crate::similar::versions_of(conn, thumbs_dir, id, &visual_matches)?;
    let subtitle_link = crate::sublinks::get(conn, id)?;
    Ok(Some(VideoDetails { video, first_seen, plays, history, copies, versions, subtitle_link }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    #[test]
    fn sessions_and_copies() {
        assert_eq!(session_seconds("2026-01-01T10:00:00Z", Some("2026-01-01T10:30:00Z"), Some(600.0)), 600, "capped at the length");
        assert_eq!(session_seconds("2026-01-01T10:00:00Z", Some("2026-01-01T10:05:00Z"), None), 300);
        assert_eq!(session_seconds("2026-01-01T10:00:00Z", None, None), 0, "never closed");

        let dir = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let conn = crate::db::open_in_memory().unwrap();
        let path = |n: &str| dir.path().join(n).to_string_lossy().to_string();
        std::fs::write(dir.path().join("a.mkv"), b"x").unwrap();
        std::fs::write(dir.path().join("b.mkv"), b"x").unwrap();
        // The last path seen becomes the video's current one.
        upsert_video(&conn, "fp", 1, None, &path("gone.mkv"), "gone.mkv").unwrap();
        upsert_video(&conn, "fp", 1, None, &path("b.mkv"), "b.mkv").unwrap();
        let id = upsert_video(&conn, "fp", 1, None, &path("a.mkv"), "a.mkv").unwrap();
        for (s, e) in [("2026-01-01T10:00:00Z", Some("2026-01-01T10:10:00Z")), ("2026-01-02T10:00:00Z", None)] {
            conn.execute("INSERT INTO watch_history(video_id, started_at, ended_at) VALUES (?, ?, ?)", rusqlite::params![id, s, e]).unwrap();
        }

        let d = load(&conn, thumbs.path(), id, None).unwrap().unwrap();
        assert_eq!(d.plays, 2);
        assert_eq!(d.history[0], Session { started_at: "2026-01-02T10:00:00Z".into(), seconds: 0 }, "newest first");
        assert_eq!(d.history[1].seconds, 600);
        assert_eq!(d.video.path.as_deref(), Some(path("a.mkv").as_str()));
        assert_eq!(d.copies, vec![path("b.mkv")], "the other copy on disk, not the current one or a missing one");
        assert!(!d.first_seen.is_empty());
    }
}
