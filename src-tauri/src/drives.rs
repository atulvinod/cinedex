//! Which drives the library spans, and fixing it up when a drive changes letter or retires.
use crate::error::{Error, Result};
use crate::library::forget_path;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

/// `"D:"` for a Windows path, uppercased; `None` for anything else.
pub fn letter_of(path: &str) -> Option<String> {
    let b = path.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| path[..2].to_ascii_uppercase())
}

/// Validate a drive letter argument like `"e:"` or `"E:\"` into `"E:"`.
pub fn parse_letter(s: &str) -> Result<String> {
    let bare = s.trim_end_matches('\\');
    letter_of(bare).filter(|_| bare.len() == 2).ok_or_else(|| Error::msg(format!("Not a drive: {s}")))
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DriveUsage {
    pub letter: String,
    pub videos: usize,
    /// Videos with no copy on any other drive.
    pub only_here: usize,
    /// Of those only here, how many carry labels.
    pub labelled_only_here: usize,
    pub total_size: u64,
    pub favorites: usize,
    pub watchlist: usize,
    pub connected: bool,
}

pub fn overview(conn: &Connection, connected: impl Fn(&str) -> bool) -> Result<Vec<DriveUsage>> {
    // video id -> (size, labelled, drives it has copies on)
    let mut videos: BTreeMap<i64, (u64, bool, HashSet<String>)> = BTreeMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT f.video_id, f.path, v.size, EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id)
             FROM video_files f JOIN videos v ON v.id = f.video_id",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, bool>(3)?)))?;
        for row in rows {
            let (id, path, size, labelled) = row?;
            if let Some(letter) = letter_of(&path) {
                let e = videos.entry(id).or_insert((size.max(0) as u64, labelled, HashSet::new()));
                e.2.insert(letter);
            }
        }
    }
    let mut drives: BTreeMap<String, DriveUsage> = BTreeMap::new();
    fn get<'a>(drives: &'a mut BTreeMap<String, DriveUsage>, letter: &str) -> &'a mut DriveUsage {
        drives.entry(letter.to_string()).or_insert_with(|| DriveUsage { letter: letter.to_string(), ..Default::default() })
    }
    for (size, labelled, letters) in videos.values() {
        for letter in letters {
            let d = get(&mut drives, letter);
            d.videos += 1;
            d.total_size += size;
            if letters.len() == 1 {
                d.only_here += 1;
                if *labelled {
                    d.labelled_only_here += 1;
                }
            }
        }
    }
    for (sql, is_fav) in [("SELECT path FROM favorite_folders", true), ("SELECT folder_path FROM watchlist WHERE folder_path IS NOT NULL", false)] {
        let mut stmt = conn.prepare(sql)?;
        let paths: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for p in paths {
            if let Some(letter) = letter_of(&p) {
                let d = get(&mut drives, &letter);
                if is_fav { d.favorites += 1 } else { d.watchlist += 1 }
            }
        }
    }
    // Watchlist videos count toward the drive their playable copy is on.
    let mut stmt = conn.prepare("SELECT v.last_known_path FROM watchlist w JOIN videos v ON v.id = w.video_id")?;
    let paths: Vec<Option<String>> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for p in paths.into_iter().flatten() {
        if let Some(letter) = letter_of(&p) {
            get(&mut drives, &letter).watchlist += 1;
        }
    }
    let mut out: Vec<DriveUsage> = drives.into_values().collect();
    for d in &mut out {
        d.connected = connected(&d.letter);
    }
    Ok(out)
}

const SAMPLE: usize = 50;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepointCheck {
    pub sampled: usize,
    pub found: usize,
}

/// Before moving `from` to `to`: how many of a sample of `from`'s files exist under `to`.
pub fn repoint_check(conn: &Connection, from: &str, to: &str, exists: impl Fn(&Path) -> bool) -> Result<RepointCheck> {
    let mut stmt = conn.prepare("SELECT path FROM video_files WHERE upper(substr(path, 1, 2)) = ?1 ORDER BY random() LIMIT ?2")?;
    let paths: Vec<String> = stmt.query_map(params![from, SAMPLE as i64], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let found = paths.iter().filter(|p| exists(Path::new(&format!("{to}{}", &p[2..])))).count();
    Ok(RepointCheck { sampled: paths.len(), found })
}

/// Rewrite every library path on `from` to the same path on `to`. Entries that already exist
/// under `to` (e.g. that drive was browsed since) win, and the old duplicates are dropped.
/// Returns how many file entries moved.
pub fn repoint(conn: &mut Connection, from: &str, to: &str) -> Result<usize> {
    let tx = conn.transaction()?;
    let on_from = |col: &str| format!("upper(substr({col}, 1, 2)) = ?1");
    let moved = tx.execute(
        &format!("UPDATE OR IGNORE video_files SET path = ?2 || substr(path, 3) WHERE {}", on_from("path")),
        params![from, to],
    )?;
    tx.execute(&format!("DELETE FROM video_files WHERE {}", on_from("path")), [from])?;
    tx.execute(
        &format!("UPDATE videos SET last_known_path = ?2 || substr(last_known_path, 3) WHERE {}", on_from("last_known_path")),
        params![from, to],
    )?;
    for (table, col) in [("favorite_folders", "path"), ("watchlist", "folder_path"), ("subtitle_links", "path")] {
        tx.execute(&format!("UPDATE OR IGNORE {table} SET {col} = ?2 || substr({col}, 3) WHERE {}", on_from(col)), params![from, to])?;
        tx.execute(&format!("DELETE FROM {table} WHERE {}", on_from(col)), [from])?;
    }
    tx.commit()?;
    Ok(moved)
}

/// Forget a retired drive: its file entries (videos with no copy elsewhere go entirely, with
/// their labels and history), plus favorites and watchlist folders on it. Returns how many
/// video records were removed.
pub fn forget_drive(conn: &Connection, thumbs_dir: &Path, letter: &str) -> Result<usize> {
    let paths: Vec<String> = {
        let mut stmt = conn.prepare("SELECT path FROM video_files WHERE upper(substr(path, 1, 2)) = ?1")?;
        let rows = stmt.query_map([letter], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut removed = 0;
    for p in paths {
        if forget_path(conn, thumbs_dir, &p)? {
            removed += 1;
        }
    }
    for (table, col) in [("favorite_folders", "path"), ("watchlist", "folder_path"), ("subtitle_links", "path")] {
        conn.execute(&format!("DELETE FROM {table} WHERE upper(substr({col}, 1, 2)) = ?1"), [letter])?;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    /// E: holds a labelled video only there and a copy of one also on D:; plus a favorite and
    /// a watchlist folder on E:.
    fn library() -> Connection {
        let conn = crate::db::open_in_memory().unwrap();
        let only_e = upsert_video(&conn, "f1", 100, None, "E:\\Shows\\a.mkv", "a.mkv").unwrap();
        upsert_video(&conn, "f2", 50, None, "E:\\Movies\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f2", 50, None, "D:\\Backup\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f3", 10, None, "D:\\c.mkv", "c.mkv").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00'); INSERT INTO video_tags VALUES ({only_e},1);
             INSERT INTO favorite_folders(path,label) VALUES ('E:\\Shows','Shows');
             INSERT INTO watchlist(folder_path,position,added_at) VALUES ('E:\\Movies',0,'t');
             INSERT INTO watch_history(video_id, started_at) VALUES ({only_e},'t');"
        ))
        .unwrap();
        conn
    }

    #[test]
    fn letters() {
        assert_eq!(letter_of("e:\\x"), Some("E:".into()));
        assert_eq!(letter_of("\\\\server\\share"), None);
        assert_eq!(parse_letter("f:\\").unwrap(), "F:");
        assert!(parse_letter("F:\\Movies").is_err());
    }

    #[test]
    fn overview_counts_per_drive() {
        let conn = library();
        let o = overview(&conn, |l| l == "D:").unwrap();
        let e = o.iter().find(|d| d.letter == "E:").unwrap();
        assert_eq!(
            (e.videos, e.only_here, e.labelled_only_here, e.total_size, e.favorites, e.watchlist, e.connected),
            (2, 1, 1, 150, 1, 1, false)
        );
        let d = o.iter().find(|d| d.letter == "D:").unwrap();
        assert_eq!((d.videos, d.only_here, d.connected), (2, 1, true));
    }

    #[test]
    fn repoint_moves_everything_and_merges_with_existing_entries() {
        let mut conn = library();
        // F: was already browsed: one of E:'s files is known there too.
        upsert_video(&conn, "f1", 100, None, "F:\\Shows\\a.mkv", "a.mkv").unwrap();

        let check = repoint_check(&conn, "E:", "F:", |p| p.to_string_lossy().contains("Shows")).unwrap();
        assert_eq!(check, RepointCheck { sampled: 2, found: 1 });

        repoint(&mut conn, "E:", "F:").unwrap();
        let list = |sql: &str| -> Vec<String> {
            let mut st = conn.prepare(sql).unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(list("SELECT path FROM video_files WHERE path LIKE 'E:%'"), Vec::<String>::new());
        assert_eq!(list("SELECT path FROM video_files WHERE path LIKE 'F:%' ORDER BY path"), vec!["F:\\Movies\\b.mkv", "F:\\Shows\\a.mkv"]);
        assert_eq!(list("SELECT last_known_path FROM videos WHERE filename = 'a.mkv'"), vec!["F:\\Shows\\a.mkv"]);
        assert_eq!(list("SELECT path FROM favorite_folders"), vec!["F:\\Shows"]);
        assert_eq!(list("SELECT folder_path FROM watchlist"), vec!["F:\\Movies"]);
        let tags: i64 = conn.query_row("SELECT COUNT(*) FROM video_tags", [], |r| r.get(0)).unwrap();
        assert_eq!(tags, 1, "labels untouched");
    }

    #[test]
    fn forgetting_a_drive_keeps_videos_with_copies_elsewhere() {
        let conn = library();
        let thumbs = tempfile::tempdir().unwrap();
        assert_eq!(forget_drive(&conn, thumbs.path(), "E:").unwrap(), 1);
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM videos"), 2, "b.mkv survives via its D: copy");
        assert_eq!(count("SELECT COUNT(*) FROM video_files WHERE path LIKE 'E:%'"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM favorite_folders"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM watchlist"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM watch_history"), 0, "only-E: video's history went with it");
        assert_eq!(count("SELECT COUNT(*) FROM tags"), 1, "the label itself stays");
    }
}
