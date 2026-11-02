//! Subtitles linked to a video by hand: any subtitle file, anywhere, loads with the video
//! when it's played (unless another subtitle is chosen for that play).
use crate::error::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleLink {
    pub path: String,
    /// False when the file was moved or deleted, or its drive isn't connected.
    pub exists: bool,
}

pub fn link(conn: &Connection, video_id: i64, path: &str) -> Result<()> {
    let name = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if !crate::srt::is_subtitle(&name) {
        return Err(Error::msg(format!("\"{name}\" isn't a subtitle file (.srt, .ass, .ssa, .vtt or .sub)")));
    }
    if !Path::new(path).is_file() {
        return Err(Error::msg(format!("\"{path}\" wasn't found")));
    }
    conn.execute(
        "INSERT INTO subtitle_links(video_id, path) VALUES (?1, ?2)
         ON CONFLICT(video_id) DO UPDATE SET path = excluded.path",
        params![video_id, path],
    )?;
    Ok(())
}

pub fn unlink(conn: &Connection, video_id: i64) -> Result<()> {
    conn.execute("DELETE FROM subtitle_links WHERE video_id = ?", [video_id])?;
    Ok(())
}

pub fn get(conn: &Connection, video_id: i64) -> Result<Option<SubtitleLink>> {
    let path: Option<String> =
        conn.query_row("SELECT path FROM subtitle_links WHERE video_id = ?", [video_id], |r| r.get(0)).optional()?;
    Ok(path.map(|path| SubtitleLink { exists: Path::new(&path).is_file(), path }))
}

/// The subtitle to load when the video is played without one chosen: the linked file, if it's there.
pub fn for_playback(conn: &Connection, video_id: i64) -> Result<Option<String>> {
    Ok(get(conn, video_id)?.filter(|l| l.exists).map(|l| l.path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    #[test]
    fn link_replace_unlink_and_cascade() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_in_memory().unwrap();
        let file = |n: &str| {
            let p = dir.path().join(n);
            std::fs::write(&p, b"1").unwrap();
            p.to_string_lossy().to_string()
        };
        let id = upsert_video(&conn, "fp", 1, None, &file("movie.mkv"), "movie.mkv").unwrap();
        let (en, de) = (file("en.srt"), file("de.ass"));

        assert!(link(&conn, id, &file("notes.txt")).is_err(), "not a subtitle");
        assert!(link(&conn, id, &dir.path().join("gone.srt").to_string_lossy()).is_err(), "missing file");

        link(&conn, id, &en).unwrap();
        assert_eq!(for_playback(&conn, id).unwrap(), Some(en.clone()));
        link(&conn, id, &de).unwrap();
        assert_eq!(get(&conn, id).unwrap(), Some(SubtitleLink { path: de.clone(), exists: true }), "a new link replaces the old");

        std::fs::remove_file(&de).unwrap();
        assert_eq!(get(&conn, id).unwrap().map(|l| l.exists), Some(false));
        assert_eq!(for_playback(&conn, id).unwrap(), None, "a missing file isn't passed to the player");

        link(&conn, id, &en).unwrap();
        unlink(&conn, id).unwrap();
        assert_eq!(get(&conn, id).unwrap(), None);

        link(&conn, id, &en).unwrap();
        conn.execute("DELETE FROM videos WHERE id = ?", [id]).unwrap();
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM subtitle_links", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "forgetting the video drops its link");
    }
}
