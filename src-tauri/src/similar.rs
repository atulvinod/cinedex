//! Likely the same video in different files: re-encodes, other resolutions and renamed
//! downloads, which the exact-fingerprint duplicate finder can't see. Two videos match
//! when their lengths agree to within a second and their filenames are alike.
use crate::error::Result;
use crate::library::{load_videos, LibraryVideo};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

/// Clips shorter than this collide on length too often to be worth guessing about.
const MIN_DURATION_S: f64 = 60.0;
const DURATION_TOLERANCE_S: f64 = 1.0;

/// Filename words that say nothing about which video it is.
const NOISE: &[&str] = &[
    "1080p", "720p", "2160p", "1440p", "480p", "1080", "720", "2160", "1440", "4k", "hd", "fhd", "uhd", "60fps", "new",
    "watch", "mp4", "mkv", "ch",
];

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SimilarGroup {
    /// Best copy first (highest resolution, then biggest file); `video.path` is a copy on disk.
    pub videos: Vec<LibraryVideo>,
    /// Bytes freed by keeping only the first one.
    pub reclaimable: u64,
    /// The copies are on more than one drive.
    pub cross_drive: bool,
}

/// Lowercased words of a filename, without its extension, a `(1)` download suffix, a
/// leading `site.com@` tag, one-letter words and [`NOISE`].
pub fn name_tokens(filename: &str) -> Vec<String> {
    let lower = filename.to_lowercase();
    let mut s = lower.as_str();
    if let Some((stem, ext)) = s.rsplit_once('.') {
        if (2..=4).contains(&ext.chars().count()) && !ext.contains(char::is_whitespace) {
            s = stem;
        }
    }
    // "name (1).mp4" is the browser's second download of "name.mp4".
    if let Some((stem, n)) = s.trim_end().strip_suffix(')').and_then(|t| t.rsplit_once('(')) {
        if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) {
            s = stem;
        }
    }
    if let Some((site, rest)) = s.split_once('@') {
        if (3..=40).contains(&site.chars().count()) && !site.contains(char::is_whitespace) {
            s = rest;
        }
    }
    s.split(|c: char| !c.is_alphanumeric())
        // Single digits stay: "Part 1" and "Part 2" are different videos.
        .filter(|w| (w.chars().count() > 1 || w.chars().all(|c| c.is_ascii_digit())) && !w.is_empty() && !NOISE.contains(w))
        .map(str::to_string)
        .collect()
}

/// The same words (ignoring spacing and punctuation), one name inside the other, or
/// at least three quarters of the shorter name's words in common.
pub fn names_match(a: &[String], b: &[String]) -> bool {
    let (ca, cb) = (a.concat(), b.concat());
    if ca.is_empty() || cb.is_empty() {
        return false;
    }
    if ca == cb {
        return ca.chars().count() >= 4;
    }
    let (short, long) = if ca.len() <= cb.len() { (&ca, &cb) } else { (&cb, &ca) };
    if short.chars().count() >= 10 && long.contains(short.as_str()) {
        return true;
    }
    let (sa, sb): (HashSet<&String>, HashSet<&String>) = (a.iter().collect(), b.iter().collect());
    let smaller = sa.len().min(sb.len());
    smaller >= 3 && sa.intersection(&sb).count() * 4 >= smaller * 3
}

fn root(parent: &mut Vec<usize>, mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

fn existing_path(conn: &Connection, id: i64) -> Result<Option<String>> {
    let mut stmt = conn.prepare_cached("SELECT path FROM video_files WHERE video_id = ? ORDER BY path")?;
    let paths: Vec<String> = stmt.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(paths.into_iter().find(|p| Path::new(p).exists()))
}

/// Groups of different videos that are probably the same, biggest savings first. Only
/// videos with a copy on disk take part, and pairs marked [`dismiss`]ed never match.
pub fn find(conn: &Connection, thumbs_dir: &Path) -> Result<Vec<SimilarGroup>> {
    let videos: Vec<(i64, Vec<String>, f64)> = {
        let mut stmt = conn.prepare("SELECT id, filename, duration_s FROM videos WHERE duration_s >= ? ORDER BY duration_s")?;
        let rows = stmt
            .query_map([MIN_DURATION_S], |r| Ok((r.get(0)?, name_tokens(&r.get::<_, String>(1)?), r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let dismissed: HashSet<(i64, i64)> = {
        let mut stmt = conn.prepare("SELECT a, b FROM not_duplicates")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        rows
    };

    // Sorted by length, so each video only needs comparing with the few just after it.
    let mut pairs = Vec::new();
    for (i, (id_a, name_a, len_a)) in videos.iter().enumerate() {
        for (j, (id_b, name_b, len_b)) in videos.iter().enumerate().skip(i + 1) {
            if len_b - len_a > DURATION_TOLERANCE_S {
                break;
            }
            if !dismissed.contains(&(*id_a.min(id_b), *id_a.max(id_b))) && names_match(name_a, name_b) {
                pairs.push((i, j));
            }
        }
    }

    // Only copies that are on disk now can be compared, played or recycled.
    let mut on_disk: HashMap<usize, String> = HashMap::new();
    for &i in pairs.iter().flat_map(|(a, b)| [a, b]) {
        if !on_disk.contains_key(&i) {
            if let Some(path) = existing_path(conn, videos[i].0)? {
                on_disk.insert(i, path);
            }
        }
    }
    let mut parent: Vec<usize> = (0..videos.len()).collect();
    for (a, b) in pairs.into_iter().filter(|(a, b)| on_disk.contains_key(a) && on_disk.contains_key(b)) {
        let (ra, rb) = (root(&mut parent, a), root(&mut parent, b));
        parent[ra] = rb;
    }
    let mut members: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for &i in on_disk.keys() {
        members.entry(root(&mut parent, i)).or_default().push(i);
    }

    let mut groups = Vec::new();
    for idx in members.into_values().filter(|m| m.len() > 1) {
        // Ids are integers we just read, so inlining them is safe.
        let ids = idx.iter().map(|&i| videos[i].0.to_string()).collect::<Vec<_>>().join(",");
        let mut list = load_videos(conn, thumbs_dir, &format!("v.id IN ({ids})"), &[], "")?;
        for v in &mut list {
            if let Some(&i) = idx.iter().find(|&&i| videos[i].0 == v.id) {
                v.path = Some(on_disk[&i].clone());
                v.online = true;
            }
        }
        list.sort_by(|a, b| b.height.unwrap_or(0).cmp(&a.height.unwrap_or(0)).then(b.size.cmp(&a.size)).then(a.id.cmp(&b.id)));
        let reclaimable = list.iter().skip(1).map(|v| v.size.max(0) as u64).sum();
        let drives: HashSet<String> =
            list.iter().filter_map(|v| v.path.as_deref()).map(|p| p.chars().take(2).collect::<String>().to_uppercase()).collect();
        groups.push(SimilarGroup { videos: list, reclaimable, cross_drive: drives.len() > 1 });
    }
    groups.sort_by(|a, b| b.reclaimable.cmp(&a.reclaimable).then_with(|| a.videos[0].filename.cmp(&b.videos[0].filename)));
    Ok(groups)
}

/// Other videos that are probably this one (same rules as [`find`]), each with a copy on disk.
pub fn versions_of(conn: &Connection, thumbs_dir: &Path, id: i64) -> Result<Vec<LibraryVideo>> {
    let row: Option<(String, Option<f64>)> = conn
        .query_row("SELECT filename, duration_s FROM videos WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((name, Some(len))) = row else { return Ok(Vec::new()) };
    if len < MIN_DURATION_S {
        return Ok(Vec::new());
    }
    let tokens = name_tokens(&name);
    let candidates: Vec<(i64, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, filename FROM videos
             WHERE id != ?1 AND duration_s BETWEEN ?2 AND ?3
               AND NOT EXISTS (SELECT 1 FROM not_duplicates WHERE a = min(?1, id) AND b = max(?1, id))",
        )?;
        let rows = stmt
            .query_map(params![id, len - DURATION_TOLERANCE_S, len + DURATION_TOLERANCE_S], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut out = Vec::new();
    for (other, filename) in candidates {
        if !names_match(&tokens, &name_tokens(&filename)) {
            continue;
        }
        let Some(path) = existing_path(conn, other)? else { continue };
        if let Some(mut v) = load_videos(conn, thumbs_dir, "v.id = ?", &[&other], "")?.into_iter().next() {
            v.path = Some(path);
            v.online = true;
            out.push(v);
        }
    }
    out.sort_by(|a, b| b.height.unwrap_or(0).cmp(&a.height.unwrap_or(0)).then(b.size.cmp(&a.size)));
    Ok(out)
}

/// Remember that these videos aren't the same, so they stop matching each other.
pub fn dismiss(conn: &Connection, ids: &[i64]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (i, a) in ids.iter().enumerate() {
        for b in &ids[i + 1..] {
            if a != b {
                tx.execute("INSERT OR IGNORE INTO not_duplicates(a, b) VALUES (?, ?)", params![a.min(b), a.max(b)])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

/// Before other copies are recycled, carry what the library knows about them over to
/// the one being kept: labels, watch history, the watched mark and a watchlist entry.
pub fn merge_into(conn: &Connection, keep: i64, others: &[i64]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for &other in others.iter().filter(|&&o| o != keep) {
        tx.execute("INSERT OR IGNORE INTO video_tags(video_id, tag_id) SELECT ?1, tag_id FROM video_tags WHERE video_id = ?2", params![keep, other])?;
        tx.execute("UPDATE watch_history SET video_id = ?1 WHERE video_id = ?2", params![keep, other])?;
        tx.execute(
            "UPDATE videos SET is_watched = 1 WHERE id = ?1 AND EXISTS (SELECT 1 FROM videos WHERE id = ?2 AND is_watched = 1)",
            params![keep, other],
        )?;
        // video_id is UNIQUE there, so this only moves the entry when the kept one has none.
        tx.execute("UPDATE OR IGNORE watchlist SET video_id = ?1 WHERE video_id = ?2", params![keep, other])?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    fn matches(a: &str, b: &str) -> bool {
        names_match(&name_tokens(a), &name_tokens(b))
    }

    #[test]
    fn filename_matching() {
        assert!(matches("javkok.com@ROYD-347.mp4", "4k688.com@ROYD-347.mp4"), "site tags ignored");
        assert!(matches("Morning Walk in the Park 1080p.mp4", "morning.walk.in.the.park.mkv"), "punctuation and noise ignored");
        assert!(matches("Trip to the Lakes (1).mp4", "Trip to the Lakes Extended Cut.mp4"), "one name inside the other");
        assert!(matches("Прогулка по летнему парку утром.mp4", "Прогулка по парку утром.mp4"), "non-Latin words count");
        assert!(!matches("Прогулка по парку.mp4", "Вечер у моря.mp4"), "non-Latin names aren't all alike");
        assert!(!matches("Holiday.mp4", "Birthday.mp4"));
        assert!(!matches("Part 1.mp4", "Part 2.mp4"), "too little to go on");
    }

    #[test]
    fn groups_similar_videos_and_merges_into_the_kept_one() {
        let dir = tempfile::tempdir().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let conn = crate::db::open_in_memory().unwrap();
        let add = |name: &str, fp: &str, size: usize, secs: f64, height: i64| -> i64 {
            let p = dir.path().join(name);
            std::fs::write(&p, vec![0u8; size]).unwrap();
            let id = upsert_video(&conn, fp, size as i64, None, &p.to_string_lossy(), name).unwrap();
            conn.execute("UPDATE videos SET duration_s = ?, height = ? WHERE id = ?", params![secs, height, id]).unwrap();
            id
        };
        let hd = add("Lake Trip 1080p.mp4", "a", 300, 1200.0, 1080);
        let uhd = add("lake.trip.2160p.mkv", "b", 900, 1200.6, 2160);
        let other = add("Lake Trip.mp4", "c", 100, 1500.0, 720); // same name, different length
        add("Mountain Hike.mp4", "d", 100, 1200.2, 1080); // same length, different name
        add("Lake Trip short.mp4", "e", 10, 30.0, 1080); // too short to judge

        let groups = find(&conn, thumbs.path()).unwrap();
        assert_eq!(groups.len(), 1);
        let ids: Vec<i64> = groups[0].videos.iter().map(|v| v.id).collect();
        assert_eq!(ids, vec![uhd, hd], "highest resolution first");
        assert_eq!(groups[0].reclaimable, 300);
        assert!(!groups[0].cross_drive);

        // The 1080p copy has a label, history and a watchlist entry; they move to the kept 4K one.
        conn.execute("INSERT INTO tags(name, color) VALUES ('trips', '#fff')", []).unwrap();
        conn.execute("INSERT INTO video_tags(video_id, tag_id) VALUES (?, 1)", [hd]).unwrap();
        conn.execute("INSERT INTO watch_history(video_id, started_at) VALUES (?, 'x')", [hd]).unwrap();
        conn.execute("UPDATE videos SET is_watched = 1 WHERE id = ?", [hd]).unwrap();
        conn.execute("INSERT INTO watchlist(video_id, position, added_at) VALUES (?, 0, 'x')", [hd]).unwrap();
        merge_into(&conn, uhd, &[hd]).unwrap();
        let one = |sql: &str| -> i64 { conn.query_row(sql, [uhd], |r| r.get(0)).unwrap() };
        assert_eq!(one("SELECT COUNT(*) FROM video_tags WHERE video_id = ?"), 1);
        assert_eq!(one("SELECT COUNT(*) FROM watch_history WHERE video_id = ?"), 1);
        assert_eq!(one("SELECT is_watched FROM videos WHERE id = ?"), 1);
        assert_eq!(one("SELECT COUNT(*) FROM watchlist WHERE video_id = ?"), 1);

        let versions: Vec<i64> = versions_of(&conn, thumbs.path(), hd).unwrap().iter().map(|v| v.id).collect();
        assert_eq!(versions, vec![uhd], "one video's versions, by the same rules");
        assert!(versions_of(&conn, thumbs.path(), other).unwrap().is_empty());

        dismiss(&conn, &[uhd, hd, other]).unwrap();
        assert!(versions_of(&conn, thumbs.path(), hd).unwrap().is_empty(), "dismissed pairs aren't versions either");
        assert!(find(&conn, thumbs.path()).unwrap().is_empty(), "dismissed pairs stop matching");
    }
}
