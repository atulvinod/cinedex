//! Smart labels: named, saved searches shown in the sidebar with live counts.
use crate::error::{Error, Result};
use crate::query;
use crate::state::AppState;
use rusqlite::{params, params_from_iter, Connection};
use serde::Serialize;
use tauri::State;

const COLORS: &[&str] = &["#a78bfa", "#38bdf8", "#34d399", "#fbbf24", "#f472b6", "#fb923c"];

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmartLabel {
    pub id: i64,
    pub name: String,
    pub query: String,
    pub color: String,
    /// Videos currently matching the search.
    pub count: i64,
}

pub fn count_matches(conn: &Connection, q: &str) -> Result<i64> {
    let c = query::compile(q);
    Ok(conn.query_row(&format!("SELECT COUNT(*) FROM videos v WHERE {}", c.where_sql), params_from_iter(c.params.iter()), |r| r.get(0))?)
}

pub fn list(conn: &Connection) -> Result<Vec<SmartLabel>> {
    let rows: Vec<(i64, String, String, String)> = {
        let mut stmt = conn.prepare("SELECT id, name, query, color FROM smart_labels ORDER BY position, name COLLATE NOCASE")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    rows.into_iter()
        .map(|(id, name, query, color)| Ok(SmartLabel { count: count_matches(conn, &query)?, id, name, query, color }))
        .collect()
}

fn clean(name: &str, query: &str) -> Result<(String, String)> {
    let (name, query) = (name.trim(), query.trim());
    if name.is_empty() {
        return Err(Error::msg("Give the smart label a name"));
    }
    if query.is_empty() {
        return Err(Error::msg("A smart label needs a search to save"));
    }
    Ok((name.to_string(), query.to_string()))
}

fn name_taken(e: rusqlite::Error, name: &str) -> Error {
    match e {
        rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => {
            Error::msg(format!("A smart label named \"{name}\" already exists"))
        }
        e => e.into(),
    }
}

pub fn create(conn: &Connection, name: &str, query: &str, color: Option<String>) -> Result<SmartLabel> {
    let (name, query) = clean(name, query)?;
    let (n, next): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(MAX(position), -1) + 1 FROM smart_labels", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let color = color.unwrap_or_else(|| COLORS[n as usize % COLORS.len()].to_string());
    conn.execute(
        "INSERT INTO smart_labels(name, query, color, position) VALUES (?1, ?2, ?3, ?4)",
        params![name, query, color, next],
    )
    .map_err(|e| name_taken(e, &name))?;
    Ok(SmartLabel { id: conn.last_insert_rowid(), count: count_matches(conn, &query)?, name, query, color })
}

pub fn update(conn: &Connection, id: i64, name: Option<String>, query: Option<String>, color: Option<String>) -> Result<()> {
    if let Some(name) = name {
        let (name, _) = clean(&name, "-")?;
        conn.execute("UPDATE smart_labels SET name = ?1 WHERE id = ?2", params![name, id]).map_err(|e| name_taken(e, &name))?;
    }
    if let Some(query) = query {
        let (_, query) = clean("-", &query)?;
        conn.execute("UPDATE smart_labels SET query = ?1 WHERE id = ?2", params![query, id])?;
    }
    if let Some(color) = color {
        conn.execute("UPDATE smart_labels SET color = ?1 WHERE id = ?2", params![color, id])?;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_smart_labels(state: State<'_, AppState>) -> Result<Vec<SmartLabel>> {
    list(&state.shared.db())
}

#[tauri::command]
pub async fn create_smart_label(state: State<'_, AppState>, name: String, query: String, color: Option<String>) -> Result<SmartLabel> {
    create(&state.shared.db(), &name, &query, color)
}

#[tauri::command]
pub async fn update_smart_label(
    state: State<'_, AppState>,
    id: i64,
    name: Option<String>,
    query: Option<String>,
    color: Option<String>,
) -> Result<()> {
    update(&state.shared.db(), id, name, query, color)
}

#[tauri::command]
pub async fn delete_smart_label(state: State<'_, AppState>, id: i64) -> Result<()> {
    state.shared.db().execute("DELETE FROM smart_labels WHERE id = ?", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::upsert_video;

    #[test]
    fn create_list_update_with_live_counts() {
        let conn = crate::db::open_in_memory().unwrap();
        let a = upsert_video(&conn, "fa", 1, None, "D:\\a.mkv", "a.mkv").unwrap();
        upsert_video(&conn, "fb", 1, None, "D:\\b.mkv", "b.mkv").unwrap();
        conn.execute_batch(&format!("INSERT INTO tags(id,name,color) VALUES (1,'Fav','#fff'); INSERT INTO video_tags VALUES ({a},1);"))
            .unwrap();

        let untagged = create(&conn, " Unlabelled ", "is:untagged", None).unwrap();
        assert_eq!((untagged.name.as_str(), untagged.count), ("Unlabelled", 1));
        create(&conn, "Favs", "tag:Fav", Some("#123456".into())).unwrap();
        assert!(create(&conn, "unlabelled", "x", None).is_err(), "names are unique, ignoring case");
        assert!(create(&conn, "Empty", "  ", None).is_err());

        let names: Vec<(String, i64)> = list(&conn).unwrap().into_iter().map(|s| (s.name, s.count)).collect();
        assert_eq!(names, vec![("Unlabelled".into(), 1), ("Favs".into(), 1)], "kept in creation order");

        // Counts follow the library.
        conn.execute("DELETE FROM video_tags", []).unwrap();
        assert_eq!(list(&conn).unwrap()[0].count, 2);

        update(&conn, untagged.id, Some("Needs labels".into()), Some("is:untagged -drive:D".into()), None).unwrap();
        let first = &list(&conn).unwrap()[0];
        assert_eq!((first.name.as_str(), first.query.as_str(), first.count), ("Needs labels", "is:untagged -drive:D", 0));
    }
}
