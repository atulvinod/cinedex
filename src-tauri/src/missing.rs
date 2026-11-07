//! Library entries for files deleted outside Cinedex: the drive is connected, the file is gone.
//! Videos on drives that aren't connected are left alone; they may well come back.
use crate::drives::letter_of;
use crate::error::Result;
use crate::library::forget_path;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

/// A drive with at least this many entries, most of them gone, looks like a different disk that
/// now has the letter; it's held back unless asked for, so a mix-up can't wipe its records.
const SUSPICIOUS_MIN: usize = 20;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissingFile {
    pub path: String,
    pub video_id: i64,
    pub filename: String,
    pub size: i64,
    pub labelled: bool,
    pub watched: bool,
    /// Another copy of the video is still known, so its labels and history stay.
    pub other_copy: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HeldBackDrive {
    pub letter: String,
    pub missing: usize,
    pub total: usize,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissingReport {
    pub files: Vec<MissingFile>,
    /// Drives where most files are gone; listed only when included.
    pub held_back: Vec<HeldBackDrive>,
}

/// Whether a file exists, asking about each folder only once: when a folder is gone, so is
/// everything in it, without touching the disk again.
struct Checker<F: Fn(&Path) -> bool> {
    exists: F,
    dirs: HashMap<PathBuf, bool>,
}

impl<F: Fn(&Path) -> bool> Checker<F> {
    fn file(&mut self, path: &Path) -> bool {
        if let Some(parent) = path.parent() {
            let present = match self.dirs.get(parent) {
                Some(&p) => p,
                None => {
                    let p = (self.exists)(parent);
                    self.dirs.insert(parent.to_path_buf(), p);
                    p
                }
            };
            if !present {
                return false;
            }
        }
        (self.exists)(path)
    }
}

/// One file entry of the library, as [`check`] needs it.
pub struct Row {
    path: String,
    video_id: i64,
    filename: String,
    size: i64,
    labelled: bool,
    watched: bool,
}

/// Every file entry; read up front so the database isn't held while disks are checked.
pub fn load(conn: &Connection) -> Result<Vec<Row>> {
    let rows: Vec<Row> = {
        let mut stmt = conn.prepare(
            "SELECT f.path, f.video_id, v.filename, v.size,
                    EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id),
                    v.is_watched OR EXISTS (SELECT 1 FROM watch_history h WHERE h.video_id = v.id)
             FROM video_files f JOIN videos v ON v.id = f.video_id
             ORDER BY f.path",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Row {
                    path: r.get(0)?,
                    video_id: r.get(1)?,
                    filename: r.get(2)?,
                    size: r.get(3)?,
                    labelled: r.get(4)?,
                    watched: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    Ok(rows)
}

#[cfg(test)]
fn find(conn: &Connection, connected: impl Fn(&str) -> bool, exists: impl Fn(&Path) -> bool, include: &[String]) -> Result<MissingReport> {
    Ok(check(load(conn)?, connected, exists, include))
}

/// Files on connected drives that no longer exist. Drives in `include` are reported in full
/// even when most of their files look gone.
pub fn check(rows: Vec<Row>, connected: impl Fn(&str) -> bool, exists: impl Fn(&Path) -> bool, include: &[String]) -> MissingReport {
    let mut online: HashMap<String, bool> = HashMap::new();
    let mut checker = Checker { exists, dirs: HashMap::new() };
    // Per drive: (entries, missing rows).
    let mut per_drive: BTreeMap<String, (usize, Vec<Row>)> = BTreeMap::new();
    // Videos with a copy that is present, or on a drive that isn't connected.
    let mut kept: HashSet<i64> = HashSet::new();
    for row in rows {
        let Some(letter) = letter_of(&row.path) else {
            kept.insert(row.video_id);
            continue;
        };
        let up = *online.entry(letter.clone()).or_insert_with(|| connected(&letter));
        if !up || checker.file(Path::new(&row.path)) {
            kept.insert(row.video_id);
            if up {
                per_drive.entry(letter).or_default().0 += 1;
            }
            continue;
        }
        let d = per_drive.entry(letter).or_default();
        d.0 += 1;
        d.1.push(row);
    }

    let mut files = Vec::new();
    let mut held_back = Vec::new();
    for (letter, (total, missing)) in per_drive {
        if missing.is_empty() {
            continue;
        }
        if total >= SUSPICIOUS_MIN && missing.len() * 2 > total && !include.iter().any(|l| l.eq_ignore_ascii_case(&letter)) {
            held_back.push(HeldBackDrive { letter, missing: missing.len(), total });
            continue;
        }
        files.extend(missing.into_iter().map(|r| MissingFile {
            other_copy: kept.contains(&r.video_id),
            path: r.path,
            video_id: r.video_id,
            filename: r.filename,
            size: r.size,
            labelled: r.labelled,
            watched: r.watched,
        }));
    }
    MissingReport { files, held_back }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cleanup {
    /// File entries dropped.
    pub files: usize,
    /// Videos dropped entirely (no copy left), with their labels and history.
    pub videos: usize,
}

/// Forget these paths, checking each again first: only ones whose drive is connected and
/// whose file is still gone.
pub fn clean(conn: &Connection, thumbs_dir: &Path, paths: &[String], connected: impl Fn(&str) -> bool, exists: impl Fn(&Path) -> bool) -> Result<Cleanup> {
    let mut out = Cleanup { files: 0, videos: 0 };
    for p in paths {
        let Some(letter) = letter_of(p) else { continue };
        if !connected(&letter) || exists(Path::new(p)) {
            continue;
        }
        let known: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM video_files WHERE path = ?)", [p], |r| r.get(0))?;
        if !known {
            continue;
        }
        if forget_path(conn, thumbs_dir, p)? {
            out.videos += 1;
        }
        out.files += 1;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    /// D: is connected; E: isn't. On D:, `gone.mkv` and `Old\x.mkv` were deleted; `b.mkv` has
    /// a copy on E:.
    fn library() -> Connection {
        let conn = crate::db::open_in_memory().unwrap();
        let gone = upsert_video(&conn, "f1", 100, None, "D:\\gone.mkv", "gone.mkv").unwrap();
        upsert_video(&conn, "f2", 50, None, "D:\\here.mkv", "here.mkv").unwrap();
        upsert_video(&conn, "f3", 10, None, "D:\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f3", 10, None, "E:\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "f4", 10, None, "D:\\Old\\x.mkv", "x.mkv").unwrap();
        upsert_video(&conn, "f5", 10, None, "E:\\away.mkv", "away.mkv").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00'); INSERT INTO video_tags VALUES ({gone},1);"
        ))
        .unwrap();
        conn
    }

    fn connected(l: &str) -> bool {
        l == "D:"
    }
    fn exists(p: &Path) -> bool {
        matches!(p.to_str().unwrap(), "D:\\" | "D:\\here.mkv")
    }

    #[test]
    fn finds_gone_files_on_connected_drives_only() {
        let conn = library();
        let r = find(&conn, connected, exists, &[]).unwrap();
        let paths: Vec<_> = r.files.iter().map(|f| (f.path.as_str(), f.labelled, f.other_copy)).collect();
        assert_eq!(paths, vec![("D:\\Old\\x.mkv", false, false), ("D:\\b.mkv", false, true), ("D:\\gone.mkv", true, false)]);
        assert!(r.held_back.is_empty());
    }

    #[test]
    fn cleaning_drops_records_and_keeps_videos_with_copies() {
        let conn = library();
        let thumbs = tempfile::tempdir().unwrap();
        let all = ["D:\\gone.mkv", "D:\\b.mkv", "D:\\here.mkv", "E:\\away.mkv"].map(String::from);
        let c = clean(&conn, thumbs.path(), &all, connected, exists).unwrap();
        assert_eq!(c, Cleanup { files: 2, videos: 1 }, "present and offline files are skipped");
        let n = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n("SELECT COUNT(*) FROM videos WHERE fingerprint = 'f1'"), 0);
        assert_eq!(n("SELECT COUNT(*) FROM videos WHERE fingerprint = 'f3'"), 1);
        assert_eq!(n("SELECT COUNT(*) FROM video_files"), 4);
    }

    #[test]
    fn a_drive_that_is_mostly_gone_is_held_back() {
        let conn = crate::db::open_in_memory().unwrap();
        for i in 0..25 {
            upsert_video(&conn, &format!("f{i}"), 1, None, &format!("D:\\v{i}.mkv"), "v.mkv").unwrap();
        }
        let r = find(&conn, connected, |p| p.to_str() == Some("D:\\"), &[]).unwrap();
        assert!(r.files.is_empty());
        assert_eq!(r.held_back, vec![HeldBackDrive { letter: "D:".into(), missing: 25, total: 25 }]);
        let r = find(&conn, connected, |p| p.to_str() == Some("D:\\"), &["d:".into()]).unwrap();
        assert_eq!(r.files.len(), 25);
    }
}
