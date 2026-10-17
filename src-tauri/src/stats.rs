//! Watch statistics from the recorded playback sessions and the library itself.
use crate::error::Result;
use crate::library::{load_videos, LibraryVideo};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub const WEEKS: usize = 12;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Week {
    /// Monday of the week (local time), `YYYY-MM-DD`.
    pub start: String,
    pub seconds: f64,
    pub sessions: i64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LabelTime {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub seconds: f64,
    pub videos: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Played {
    pub video: LibraryVideo,
    pub sessions: i64,
    pub seconds: f64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    pub label: String,
    pub count: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub weeks: Vec<Week>,
    pub this_week_seconds: f64,
    pub last_week_seconds: f64,
    pub total_seconds: f64,
    pub sessions: i64,
    pub videos_started: i64,
    pub videos_finished: i64,
    /// Consecutive days, ending today or yesterday, with at least one session.
    pub streak_days: i64,
    pub library_videos: i64,
    pub library_unwatched: i64,
    pub library_size: i64,
    pub library_seconds: f64,
    pub top_labels: Vec<LabelTime>,
    pub most_played: Vec<Played>,
    pub resolutions: Vec<Bucket>,
}

fn monday_of(d: NaiveDate) -> NaiveDate {
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

/// One playback session: when it started (local) and how long it lasted, in seconds.
/// The length is how long the player was open, capped at the video's duration.
fn session_seconds(started: &str, ended: Option<&str>, duration: Option<f64>) -> Option<(DateTime<Local>, f64)> {
    let start = DateTime::parse_from_rfc3339(started).ok()?.with_timezone(&Local);
    let secs = ended
        .and_then(|e| DateTime::parse_from_rfc3339(e).ok())
        .map(|end| (end.with_timezone(&Local) - start).num_milliseconds() as f64 / 1000.0)
        .unwrap_or(0.0)
        .max(0.0);
    Some((start, duration.map_or(secs, |d| secs.min(d))))
}

pub fn compute(conn: &Connection, thumbs_dir: &Path, now: DateTime<Local>) -> Result<Stats> {
    // Sessions with their video's duration.
    let sessions: Vec<(i64, String, Option<String>, Option<f64>)> = {
        let mut stmt = conn.prepare(
            "SELECT h.video_id, h.started_at, h.ended_at, v.duration_s FROM watch_history h JOIN videos v ON v.id = h.video_id",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    let labels_of: HashMap<i64, Vec<i64>> = {
        let mut map: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut stmt = conn.prepare("SELECT video_id, tag_id FROM video_tags")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (v, t) = row?;
            map.entry(v).or_default().push(t);
        }
        map
    };

    let today = now.date_naive();
    let this_monday = monday_of(today);
    let first_monday = this_monday - Duration::weeks(WEEKS as i64 - 1);
    let mut weeks: Vec<Week> = (0..WEEKS)
        .map(|i| Week { start: (first_monday + Duration::weeks(i as i64)).to_string(), seconds: 0.0, sessions: 0 })
        .collect();
    let mut total = 0.0;
    let mut days: HashSet<NaiveDate> = HashSet::new();
    let mut per_video: HashMap<i64, (i64, f64)> = HashMap::new();
    let mut per_label: HashMap<i64, (f64, HashSet<i64>)> = HashMap::new();

    for (video, started, ended, duration) in &sessions {
        let Some((start, secs)) = session_seconds(started, ended.as_deref(), *duration) else { continue };
        total += secs;
        days.insert(start.date_naive());
        let e = per_video.entry(*video).or_insert((0, 0.0));
        e.0 += 1;
        e.1 += secs;
        for tag in labels_of.get(video).into_iter().flatten() {
            let l = per_label.entry(*tag).or_insert((0.0, HashSet::new()));
            l.0 += secs;
            l.1.insert(*video);
        }
        let week = (monday_of(start.date_naive()) - first_monday).num_weeks();
        if (0..WEEKS as i64).contains(&week) {
            let w = &mut weeks[week as usize];
            w.seconds += secs;
            w.sessions += 1;
        }
    }

    // Streak: allowed to start yesterday, so it doesn't reset first thing in the morning.
    let mut day = if days.contains(&today) { today } else { today - Duration::days(1) };
    let mut streak_days = 0;
    while days.contains(&day) {
        streak_days += 1;
        day -= Duration::days(1);
    }

    let mut top_labels: Vec<LabelTime> = {
        let mut stmt = conn.prepare("SELECT id, name, color FROM tags")?;
        let tags: Vec<(i64, String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        tags.into_iter()
            .filter_map(|(id, name, color)| {
                let (seconds, videos) = per_label.get(&id)?;
                Some(LabelTime { id, name, color, seconds: *seconds, videos: videos.len() as i64 })
            })
            .filter(|l| l.seconds > 0.0)
            .collect()
    };
    top_labels.sort_by(|a, b| b.seconds.total_cmp(&a.seconds).then_with(|| a.name.cmp(&b.name)));
    top_labels.truncate(8);

    let mut ranked: Vec<(i64, i64, f64)> = per_video.iter().map(|(v, (n, s))| (*v, *n, *s)).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(b.2.total_cmp(&a.2)).then(a.0.cmp(&b.0)));
    let mut most_played = Vec::new();
    for (id, sessions, seconds) in ranked.into_iter().take(5) {
        if let Some(video) = load_videos(conn, thumbs_dir, "v.id = ?", &[&id], "")?.into_iter().next() {
            most_played.push(Played { video, sessions, seconds });
        }
    }

    let one = |sql: &str| -> rusqlite::Result<i64> { conn.query_row(sql, [], |r| r.get(0)) };
    let resolutions = [
        ("4K", "width >= 3800"),
        ("1440p", "width >= 2500 AND width < 3800"),
        ("1080p", "width >= 1900 AND width < 2500"),
        ("720p", "width >= 1260 AND width < 1900"),
        ("SD", "width < 1260"),
        ("Unknown", "width IS NULL"),
    ]
    .into_iter()
    .map(|(label, cond)| Ok(Bucket { label: label.into(), count: one(&format!("SELECT COUNT(*) FROM videos WHERE {cond}"))? }))
    .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(Stats {
        this_week_seconds: weeks[WEEKS - 1].seconds,
        last_week_seconds: weeks[WEEKS - 2].seconds,
        weeks,
        total_seconds: total,
        sessions: sessions.len() as i64,
        videos_started: per_video.len() as i64,
        videos_finished: one("SELECT COUNT(*) FROM videos WHERE is_watched = 1")?,
        streak_days,
        library_videos: one("SELECT COUNT(*) FROM videos")?,
        library_unwatched: one("SELECT COUNT(*) FROM videos WHERE is_watched = 0")?,
        library_size: one("SELECT COALESCE(SUM(size), 0) FROM videos")?,
        library_seconds: conn.query_row("SELECT COALESCE(SUM(duration_s), 0.0) FROM videos", [], |r| r.get(0))?,
        top_labels,
        most_played,
        resolutions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;
    use chrono::TimeZone;
    use rusqlite::params;

    #[test]
    fn computes_weekly_time_labels_streak_and_library_numbers() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        // Wednesday 14 Oct 2026, noon local time.
        let now = Local.with_ymd_and_hms(2026, 10, 14, 12, 0, 0).unwrap();
        let a = upsert_video(&conn, "fa", 1000, None, "D:\\a.mkv", "a.mkv").unwrap();
        let b = upsert_video(&conn, "fb", 500, None, "D:\\b.mkv", "b.mkv").unwrap();
        upsert_video(&conn, "fc", 10, None, "D:\\c.mkv", "c.mkv").unwrap();
        conn.execute_batch(&format!(
            "UPDATE videos SET duration_s = 3600, width = 3840, is_watched = 1 WHERE id = {a};
             UPDATE videos SET duration_s = 600, width = 1920 WHERE id = {b};
             INSERT INTO tags(id,name,color) VALUES (1,'Fav','#f00'),(2,'Short','#0f0'),(3,'Unused','#00f');
             INSERT INTO video_tags VALUES ({a},1),({b},1),({b},2);"
        ))
        .unwrap();
        let session = |video: i64, days_ago: i64, minutes: i64| {
            let start = now - Duration::days(days_ago);
            conn.execute(
                "INSERT INTO watch_history(video_id, started_at, ended_at, position_s) VALUES (?1, ?2, ?3, 0)",
                params![video, start.to_rfc3339(), (start + Duration::minutes(minutes)).to_rfc3339()],
            )
            .unwrap();
        };
        session(a, 0, 30); // today (Wed)
        session(a, 1, 30); // Tue, same week
        session(b, 2, 60); // Mon, same week; capped at b's 10-minute length
        session(a, 7, 20); // previous week
        session(b, 100, 5); // outside the 12-week window, still counts in totals
        conn.execute("INSERT INTO watch_history(video_id, started_at) VALUES (?1, ?2)", params![a, now.to_rfc3339()]).unwrap(); // still open

        let s = compute(&conn, thumbs.path(), now).unwrap();
        assert_eq!(s.weeks.len(), WEEKS);
        assert_eq!(s.weeks[WEEKS - 1].start, "2026-10-12", "weeks start on Monday");
        assert_eq!(s.this_week_seconds, (30.0 + 30.0 + 10.0) * 60.0);
        assert_eq!(s.weeks[WEEKS - 1].sessions, 4, "an unfinished session counts as a session with no time");
        assert_eq!(s.last_week_seconds, 20.0 * 60.0);
        assert_eq!(s.total_seconds, (30.0 + 30.0 + 10.0 + 20.0 + 5.0) * 60.0);
        assert_eq!((s.sessions, s.videos_started, s.videos_finished), (6, 2, 1));
        assert_eq!(s.streak_days, 3, "Mon, Tue and Wed");

        let labels: Vec<(&str, f64, i64)> = s.top_labels.iter().map(|l| (l.name.as_str(), l.seconds / 60.0, l.videos)).collect();
        assert_eq!(labels, vec![("Fav", 95.0, 2), ("Short", 15.0, 1)], "unused labels left out");
        assert_eq!(s.most_played.first().map(|p| (p.video.filename.as_str(), p.sessions)), Some(("a.mkv", 4)));

        assert_eq!((s.library_videos, s.library_unwatched, s.library_size), (3, 2, 1510));
        assert_eq!(s.library_seconds, 4200.0);
        let res: Vec<(&str, i64)> = s.resolutions.iter().map(|b| (b.label.as_str(), b.count)).collect();
        assert_eq!(res, vec![("4K", 1), ("1440p", 0), ("1080p", 1), ("720p", 0), ("SD", 0), ("Unknown", 1)]);
    }

    #[test]
    fn streak_survives_until_the_end_of_the_next_day() {
        let conn = crate::db::open_in_memory().unwrap();
        let thumbs = tempfile::tempdir().unwrap();
        let now = Local.with_ymd_and_hms(2026, 10, 14, 9, 0, 0).unwrap();
        let a = upsert_video(&conn, "fa", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        for days_ago in [1, 2, 4] {
            let start = now - Duration::days(days_ago);
            conn.execute(
                "INSERT INTO watch_history(video_id, started_at, ended_at) VALUES (?1, ?2, ?3)",
                params![a, start.to_rfc3339(), (start + Duration::minutes(5)).to_rfc3339()],
            )
            .unwrap();
        }
        assert_eq!(compute(&conn, thumbs.path(), now).unwrap().streak_days, 2, "nothing yet today; yesterday and the day before");
    }
}
