//! Tiny search language compiled to a SQL WHERE clause over `videos v`.
//!
//! - `tag:anime tag:1080p`  both tags (AND)
//! - `tag:a|b`              either tag (OR)
//! - `-tag:x`               exclude tag (any filter can be negated with `-`)
//! - `tag:"sci fi"`         quoted values
//! - `is:watched`, `is:unwatched`, `is:untagged`
//! - `added:7d`             added to the library in the last 7 days (also `24h`, `2w`)
//! - `res:4k|1080p`         resolution: `4k`, `1440p`, `1080p`, `720p`, `sd`
//! - `len:>30m`, `len:<10m` duration (`s`, `m` or `h`)
//! - `drive:F`              last known location is on drive F:
//! - anything else          filename contains text
//!
//! Every value is bound as a parameter; nothing user-supplied is spliced into SQL.
//! Filters with values that don't parse (e.g. `len:soon`) are ignored.

use chrono::{DateTime, Duration, Utc};

#[derive(Debug, PartialEq)]
pub struct Compiled {
    pub where_sql: String,
    pub params: Vec<String>,
}

fn tokenize(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for c in input.chars() {
        match c {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// `7d`, `24h`, `2w` -> a duration.
fn parse_age(s: &str) -> Option<Duration> {
    let (num, unit) = s.split_at(s.len().checked_sub(1)?);
    let n: i64 = num.parse().ok().filter(|n| *n > 0)?;
    match unit {
        "h" => Some(Duration::hours(n)),
        "d" => Some(Duration::days(n)),
        "w" => Some(Duration::weeks(n)),
        _ => None,
    }
}

/// `>30m`, `<1h`, `>=90s` -> (operator, seconds).
fn parse_length(s: &str) -> Option<(&'static str, f64)> {
    let (op, rest) = if let Some(r) = s.strip_prefix(">=") {
        (">=", r)
    } else if let Some(r) = s.strip_prefix("<=") {
        ("<=", r)
    } else if let Some(r) = s.strip_prefix('>') {
        (">", r)
    } else if let Some(r) = s.strip_prefix('<') {
        ("<", r)
    } else {
        return None;
    };
    let (num, unit) = rest.split_at(rest.len().checked_sub(1)?);
    let n: f64 = num.parse().ok().filter(|n: &f64| *n >= 0.0)?;
    let secs = match unit {
        "s" => n,
        "m" => n * 60.0,
        "h" => n * 3600.0,
        _ => return None,
    };
    Some((op, secs))
}

/// Width bands, matching the resolution badges on video cards.
fn resolution_clause(name: &str) -> Option<&'static str> {
    Some(match name {
        "4k" | "2160p" => "v.width >= 3800",
        "1440p" | "2k" => "(v.width >= 2500 AND v.width < 3800)",
        "1080p" => "(v.width >= 1900 AND v.width < 2500)",
        "720p" => "(v.width >= 1260 AND v.width < 1900)",
        "sd" | "480p" => "v.width < 1260",
        _ => return None,
    })
}

pub fn compile(input: &str) -> Compiled {
    compile_at(input, Utc::now())
}

/// [`compile`] with an explicit "now", so `added:` filters are testable.
pub fn compile_at(input: &str, now: DateTime<Utc>) -> Compiled {
    let mut clauses = Vec::new();
    let mut params = Vec::new();

    for tok in tokenize(input) {
        let (negate, body) = match tok.strip_prefix('-') {
            Some(rest) if !rest.is_empty() => (true, rest),
            _ => (false, tok.as_str()),
        };
        let lower = body.to_ascii_lowercase();
        let value = |prefix: &str| lower.strip_prefix(prefix).map(|_| &body[prefix.len()..]);

        let clause = if let Some(names) = value("tag:") {
            let names: Vec<&str> = names.split('|').filter(|n| !n.is_empty()).collect();
            if names.is_empty() {
                continue;
            }
            let placeholders = vec!["?"; names.len()].join(",");
            params.extend(names.iter().map(|n| n.to_string()));
            format!(
                "EXISTS (SELECT 1 FROM video_tags vt JOIN tags t ON t.id = vt.tag_id \
                 WHERE vt.video_id = v.id AND t.name COLLATE NOCASE IN ({placeholders}))"
            )
        } else if lower == "is:watched" {
            "v.is_watched = 1".to_string()
        } else if lower == "is:unwatched" {
            "v.is_watched = 0".to_string()
        } else if lower == "is:untagged" {
            "NOT EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id)".to_string()
        } else if let Some(age) = value("added:") {
            let Some(age) = parse_age(&age.to_ascii_lowercase()) else { continue };
            // first_seen is stored as RFC 3339 in UTC, so text comparison orders correctly.
            params.push((now - age).to_rfc3339());
            "v.first_seen >= ?".to_string()
        } else if let Some(bands) = value("res:") {
            let parts: Option<Vec<&str>> = bands.to_ascii_lowercase().split('|').map(resolution_clause).collect();
            let Some(parts) = parts.filter(|p| !p.is_empty()) else { continue };
            format!("(v.width IS NOT NULL AND ({}))", parts.join(" OR "))
        } else if let Some(len) = value("len:") {
            let Some((op, secs)) = parse_length(&len.to_ascii_lowercase()) else { continue };
            params.push(secs.to_string());
            format!("(v.duration_s IS NOT NULL AND v.duration_s {op} CAST(? AS REAL))")
        } else if let Some(drive) = value("drive:") {
            let letter = drive.trim_end_matches(['\\', ':']).to_ascii_uppercase();
            if letter.len() != 1 || !letter.chars().all(|c| c.is_ascii_alphabetic()) {
                continue;
            }
            params.push(format!("{letter}:"));
            "upper(substr(v.last_known_path, 1, 2)) = ?".to_string()
        } else {
            params.push(format!("%{}%", escape_like(body)));
            "v.filename LIKE ? ESCAPE '\\'".to_string()
        };
        clauses.push(if negate { format!("NOT ({clause})") } else { clause });
    }

    Compiled {
        where_sql: if clauses.is_empty() { "1=1".into() } else { clauses.join(" AND ") },
        params,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params_from_iter;

    #[test]
    fn tokenizes_quotes() {
        assert_eq!(tokenize(r#"tag:"sci fi" foo"#), vec!["tag:sci fi", "foo"]);
    }

    #[test]
    fn empty_query_matches_all() {
        assert_eq!(compile("  ").where_sql, "1=1");
    }

    #[test]
    fn builds_params() {
        let c = compile("tag:a|b -tag:x is:unwatched 50%");
        assert_eq!(c.params, vec!["a", "b", "x", "%50\\%%"]);
        assert!(c.where_sql.contains("NOT (EXISTS"));
        assert!(c.where_sql.contains("v.is_watched = 0"));
    }

    #[test]
    fn parses_ages_and_lengths() {
        assert_eq!(parse_age("7d"), Some(Duration::days(7)));
        assert_eq!(parse_age("2w"), Some(Duration::weeks(2)));
        assert_eq!(parse_age("0d"), None);
        assert_eq!(parse_age("soon"), None);
        assert_eq!(parse_length(">30m"), Some((">", 1800.0)));
        assert_eq!(parse_length("<=1.5h"), Some(("<=", 5400.0)));
        assert_eq!(parse_length("30m"), None, "needs a comparison");
        // Unparseable filters are ignored rather than turned into text searches.
        assert_eq!(compile("len:soon res:huge added:x drive:FF").where_sql, "1=1");
    }

    #[test]
    fn executes_against_schema() {
        let conn = crate::db::open_in_memory().unwrap();
        let now: DateTime<Utc> = "2026-10-17T12:00:00Z".parse().unwrap();
        let ago = |days: i64| (now - Duration::days(days)).to_rfc3339();
        conn.execute_batch(&format!(
            "INSERT INTO videos(id,fingerprint,size,filename,first_seen,last_seen,is_watched,width,duration_s,last_known_path) VALUES
               (1,'f1',1,'Alpha.mkv','{a}','t',0,3840,4000,'F:\\a\\Alpha.mkv'),
               (2,'f2',1,'Beta.mkv','{b}','t',1,1920,600,'G:\\Beta.mkv'),
               (3,'f3',1,'Gamma.mkv','{c}','t',0,1280,NULL,'f:\\Gamma.mkv'),
               (4,'f4',1,'Delta.mkv','{c}','t',0,NULL,2400,NULL);
             INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00'),(2,'HD','#0f0');
             INSERT INTO video_tags VALUES (1,1),(1,2),(2,1),(3,2);",
            a = ago(1),
            b = ago(10),
            c = ago(40)
        ))
        .unwrap();
        let run = |q: &str| -> Vec<i64> {
            let c = compile_at(q, now);
            let sql = format!("SELECT v.id FROM videos v WHERE {} ORDER BY v.id", c.where_sql);
            let mut st = conn.prepare(&sql).unwrap();
            st.query_map(params_from_iter(c.params.iter()), |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(run("tag:anime"), vec![1, 2]);
        assert_eq!(run("tag:anime tag:hd"), vec![1]);
        assert_eq!(run("tag:anime -tag:hd"), vec![2]);
        assert_eq!(run("tag:anime|hd is:unwatched"), vec![1, 3]);
        assert_eq!(run("gam"), vec![3]);
        assert_eq!(run("-is:watched"), vec![1, 3, 4]);
        assert_eq!(run("is:untagged"), vec![4]);

        assert_eq!(run("added:7d"), vec![1]);
        assert_eq!(run("added:2w"), vec![1, 2]);
        assert_eq!(run("-added:30d"), vec![3, 4]);
        assert_eq!(run("res:4k"), vec![1]);
        assert_eq!(run("res:1080p|720p"), vec![2, 3]);
        assert_eq!(run("-res:4k"), vec![2, 3, 4], "unknown resolution counts as not 4K");
        assert_eq!(run("len:>30m"), vec![1, 4]);
        assert_eq!(run("len:<=10m"), vec![2]);
        assert_eq!(run("drive:F"), vec![1, 3], "case-insensitive drive letter");
        assert_eq!(run("drive:g: is:watched"), vec![2]);
    }
}
