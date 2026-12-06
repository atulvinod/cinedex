use rusqlite::Connection;

/// Each entry is applied once, in order; `PRAGMA user_version` tracks progress.
const MIGRATIONS: &[&str] = &[
    // v1: initial schema
    "CREATE TABLE videos (
        id              INTEGER PRIMARY KEY,
        fingerprint     TEXT NOT NULL UNIQUE,
        size            INTEGER NOT NULL,
        mtime           INTEGER,
        duration_s      REAL,
        width           INTEGER,
        height          INTEGER,
        codec           TEXT,
        last_known_path TEXT,
        filename        TEXT NOT NULL,
        first_seen      TEXT NOT NULL,
        last_seen       TEXT NOT NULL,
        is_watched      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_videos_path ON videos(last_known_path);
    CREATE INDEX idx_videos_filename ON videos(filename);

    CREATE TABLE tags (
        id    INTEGER PRIMARY KEY,
        name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
        color TEXT NOT NULL
    );

    CREATE TABLE video_tags (
        video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        tag_id   INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (video_id, tag_id)
    );
    CREATE INDEX idx_video_tags_tag ON video_tags(tag_id);

    CREATE TABLE watch_history (
        id          INTEGER PRIMARY KEY,
        video_id    INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        started_at  TEXT NOT NULL,
        ended_at    TEXT,
        position_s  REAL NOT NULL DEFAULT 0,
        duration_s  REAL
    );
    CREATE INDEX idx_history_video ON watch_history(video_id);
    CREATE INDEX idx_history_started ON watch_history(started_at);

    CREATE TABLE favorite_folders (
        id         INTEGER PRIMARY KEY,
        path       TEXT NOT NULL UNIQUE,
        label      TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );",
    // v2: every on-disk path known for a video, so duplicate copies share one record
    // without fighting over `last_known_path`.
    "CREATE TABLE video_files (
        path     TEXT PRIMARY KEY,
        video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        size     INTEGER NOT NULL,
        mtime    INTEGER
    );
    CREATE INDEX idx_video_files_video ON video_files(video_id);
    INSERT OR IGNORE INTO video_files(path, video_id, size, mtime)
        SELECT last_known_path, id, size, mtime FROM videos WHERE last_known_path IS NOT NULL;",
    // v3: today's watchlist, an ordered to-do list of videos and folders.
    "CREATE TABLE watchlist (
        id          INTEGER PRIMARY KEY,
        video_id    INTEGER UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
        folder_path TEXT UNIQUE COLLATE NOCASE,
        position    INTEGER NOT NULL,
        done        INTEGER NOT NULL DEFAULT 0,
        added_at    TEXT NOT NULL,
        CHECK ((video_id IS NULL) != (folder_path IS NULL))
    );",
    // v4: smart labels, saved searches shown in the sidebar.
    "CREATE TABLE smart_labels (
        id       INTEGER PRIMARY KEY,
        name     TEXT NOT NULL UNIQUE COLLATE NOCASE,
        query    TEXT NOT NULL,
        color    TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0
    );",
    // v5: pairs of videos the user said aren't the same video (smaller id first).
    "CREATE TABLE not_duplicates (
        a INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        b INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        PRIMARY KEY (a, b),
        CHECK (a < b)
    );",
    // v6: a subtitle file linked to a video, loaded whenever it's played.
    "CREATE TABLE subtitle_links (
        video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
        path     TEXT NOT NULL
    );",
    // v7: last-seen metadata & disk space snapshots for drives (stays visible while offline).
    "CREATE TABLE drive_snapshots (
        letter      TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        kind        TEXT NOT NULL,
        total_bytes INTEGER NOT NULL,
        free_bytes  INTEGER NOT NULL,
        last_seen   TEXT NOT NULL
    );",
    // v8: multiple playlists — the existing Watchlist becomes built-in playlist #1, and items can
    // belong to several playlists independently with their own order and done state.
    "CREATE TABLE playlists (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
        position   INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO playlists(id, name, position, created_at)
        VALUES (1, 'Watchlist', 0, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

    CREATE TABLE watchlist_v2 (
        id          INTEGER PRIMARY KEY,
        playlist_id INTEGER NOT NULL DEFAULT 1 REFERENCES playlists(id) ON DELETE CASCADE,
        video_id    INTEGER REFERENCES videos(id) ON DELETE CASCADE,
        folder_path TEXT COLLATE NOCASE,
        position    INTEGER NOT NULL,
        done        INTEGER NOT NULL DEFAULT 0,
        added_at    TEXT NOT NULL,
        CHECK ((video_id IS NULL) != (folder_path IS NULL)),
        UNIQUE (playlist_id, video_id),
        UNIQUE (playlist_id, folder_path)
    );
    INSERT INTO watchlist_v2(id, playlist_id, video_id, folder_path, position, done, added_at)
        SELECT id, 1, video_id, folder_path, position, done, added_at FROM watchlist;
    DROP TABLE watchlist;
    ALTER TABLE watchlist_v2 RENAME TO watchlist;
    CREATE INDEX idx_watchlist_playlist ON watchlist(playlist_id, position);",
];

/// Schema version a fully migrated library has.
pub fn latest_version() -> usize {
    MIGRATIONS.len()
}

#[cfg(test)]
pub fn first_migration() -> &'static str {
    MIGRATIONS[0]
}

pub fn run(conn: &Connection) -> rusqlite::Result<()> {
    let current: usize = conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1))?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrations_apply_and_are_idempotent() {
        let conn = super::super::open_in_memory().unwrap();
        super::run(&conn).unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, super::MIGRATIONS.len());
    }
}
