//! Tiny search language compiled to a SQL WHERE clause over `videos v`.
//!
//! - `tag:anime tag:1080p`  both tags (AND)
//! - `tag:a|b`              either tag (OR)
//! - `-tag:x`               exclude tag
//! - `tag:"sci fi"`         quoted values
//! - `is:watched`, `is:unwatched`, `is:untagged`
//! - anything else          filename contains text
//!
//! Every value is bound as a parameter; nothing user-supplied is spliced into SQL.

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

pub fn compile(input: &str) -> Compiled {
    let mut clauses = Vec::new();
    let mut params = Vec::new();

    for tok in tokenize(input) {
        let (negate, body) = match tok.strip_prefix('-') {
            Some(rest) if !rest.is_empty() => (true, rest),
            _ => (false, tok.as_str()),
        };
        let lower = body.to_ascii_lowercase();

        let clause = if let Some(names) = lower.strip_prefix("tag:").map(|_| &body[4..]) {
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
    fn executes_against_schema() {
        let conn = crate::db::open_in_memory().unwrap();
        conn.execute_batch(
            "INSERT INTO videos(id,fingerprint,size,filename,first_seen,last_seen,is_watched) VALUES
               (1,'f1',1,'Alpha.mkv','t','t',0),(2,'f2',1,'Beta.mkv','t','t',1),(3,'f3',1,'Gamma.mkv','t','t',0);
             INSERT INTO tags(id,name,color) VALUES (1,'Anime','#f00'),(2,'HD','#0f0');
             INSERT INTO video_tags VALUES (1,1),(1,2),(2,1),(3,2);",
        )
        .unwrap();
        let run = |q: &str| -> Vec<i64> {
            let c = compile(q);
            let sql = format!("SELECT v.id FROM videos v WHERE {} ORDER BY v.id", c.where_sql);
            let mut st = conn.prepare(&sql).unwrap();
            st.query_map(params_from_iter(c.params.iter()), |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(run("tag:anime"), vec![1, 2]);
        assert_eq!(run("tag:anime tag:hd"), vec![1]);
        assert_eq!(run("tag:anime -tag:hd"), vec![2]);
        assert_eq!(run("tag:anime|hd is:unwatched"), vec![1, 3]);
        assert_eq!(run("gam"), vec![3]);
        assert_eq!(run("-is:watched"), vec![1, 3]);
    }
}
