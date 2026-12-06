use crate::error::{Error, Result};
use crate::library::{file_created, file_mtime, load_videos, normalize_path, LibraryVideo};
use crate::srt::{is_subtitle, is_video, pair};
use crate::state::AppState;
use rusqlite::ToSql;
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    pub path: String,
    pub label: String,
    pub kind: String,
    /// Capacity and free space in bytes; None when Windows can't report them.
    pub total_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
    pub created: Option<i64>,
    pub mtime: Option<i64>,
}

impl FolderEntry {
    fn new(dir: &Path, name: String, meta: &std::fs::Metadata) -> Self {
        FolderEntry {
            path: dir.join(&name).to_string_lossy().to_string(),
            name,
            created: file_created(meta),
            mtime: file_mtime(meta),
        }
    }
}


#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SubFile {
    pub name: String,
    pub path: String,
    pub lang: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFile {
    pub name: String,
    pub path: String,
    pub size: i64,
    pub mtime: Option<i64>,
    pub created: Option<i64>,
    pub subtitles: Vec<SubFile>,
    /// Library record, once the file has been fingerprinted.
    pub video: Option<LibraryVideo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub parent: Option<String>,
    pub folders: Vec<FolderEntry>,
    pub videos: Vec<VideoFile>,
    /// Every subtitle file in the folder, matched to a video or not.
    pub subtitles: Vec<SubFile>,
}

#[tauri::command]
pub async fn list_drives(state: State<'_, AppState>) -> Result<Vec<Drive>> {
    let live = drives();
    // Record connected drive snapshots (throttled to once/min unless the drive set changes).
    static LAST: std::sync::Mutex<Option<(std::time::Instant, Vec<String>)>> = std::sync::Mutex::new(None);
    let letters: Vec<String> = live.iter().map(|d| d.path.clone()).collect();
    let should_record = {
        let mut guard = LAST.lock().unwrap_or_else(|p| p.into_inner());
        let due = match &*guard {
            Some((at, prev)) => prev != &letters || at.elapsed() >= std::time::Duration::from_secs(60),
            None => true,
        };
        if due {
            *guard = Some((std::time::Instant::now(), letters));
        }
        due
    };
    if should_record {
        let _ = crate::drives::record_snapshots(&state.shared.db(), &live);
    }
    Ok(live)
}

#[cfg(windows)]
pub(crate) fn drives() -> Vec<Drive> {
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root = format!("{letter}:\\");
        let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let kind = match unsafe { GetDriveTypeW(wide.as_ptr()) } {
            2 => "removable",
            3 => "fixed",
            4 => "network",
            5 => "optical",
            6 => "ram",
            _ => continue,
        };
        let mut name = [0u16; 261];
        // Fails for empty card readers / optical drives; skip those.
        let ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                name.as_mut_ptr(),
                name.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        };
        if ok == 0 {
            continue;
        }
        let len = name.iter().position(|&c| c == 0).unwrap_or(0);
        let label = String::from_utf16_lossy(&name[..len]);
        let (mut total, mut free) = (0u64, 0u64);
        let space_ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), std::ptr::null_mut(), &mut total, &mut free) } != 0;
        out.push(Drive {
            label: if label.is_empty() { "Local Disk".into() } else { label },
            path: root,
            kind: kind.into(),
            total_bytes: (space_ok && total > 0).then_some(total),
            free_bytes: (space_ok && total > 0).then_some(free),
        });
    }
    out
}

#[cfg(not(windows))]
pub(crate) fn drives() -> Vec<Drive> {
    vec![Drive { path: "/".into(), label: "Root".into(), kind: "fixed".into(), total_bytes: None, free_bytes: None }]
}

fn is_hidden(meta: &std::fs::Metadata, name: &str) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        if meta.file_attributes() & (HIDDEN | SYSTEM) != 0 {
            return true;
        }
    }
    let _ = meta;
    name.starts_with('.') || name.starts_with('$')
}

/// Case-insensitive natural ordering, so "Episode 2" sorts before "Episode 10".
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = a.peek().copied().filter(char::is_ascii_digit) {
                    na.push(c);
                    a.next();
                }
                let mut nb = String::new();
                while let Some(c) = b.peek().copied().filter(char::is_ascii_digit) {
                    nb.push(c);
                    b.next();
                }
                let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
                let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.to_lowercase().cmp(y.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                a.next();
                b.next();
            }
        }
    }
}

#[tauri::command]
pub async fn list_dir(state: State<'_, AppState>, path: String) -> Result<DirListing> {
    let dir_str = normalize_path(&path);
    let dir = Path::new(&dir_str);
    if !dir.is_dir() {
        return Err(Error::msg(format!("Folder not found: {dir_str}")));
    }

    let mut folders = Vec::new();
    let mut video_entries: Vec<(String, i64, Option<i64>, Option<i64>)> = Vec::new();
    let mut sub_names: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        if is_hidden(&meta, &name) {
            continue;
        }
        if meta.is_dir() {
            folders.push(FolderEntry::new(dir, name, &meta));
        } else if is_video(&name) {
            video_entries.push((name, meta.len() as i64, file_mtime(&meta), file_created(&meta)));
        } else if is_subtitle(&name) {
            sub_names.push(name);
        }
    }
    folders.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    video_entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    sub_names.sort_by(|a, b| natural_cmp(a, b));

    // Pair subtitles with videos.
    let names: Vec<String> = video_entries.iter().map(|v| v.0.clone()).collect();
    let mut subs_by_video: HashMap<usize, Vec<SubFile>> = HashMap::new();
    let mut subtitles = Vec::new();
    for name in sub_names {
        let sub = |lang| SubFile { path: dir.join(&name).to_string_lossy().to_string(), name: name.clone(), lang };
        match pair(&names, &name) {
            Some((i, lang)) => {
                subs_by_video.entry(i).or_default().push(sub(lang.clone()));
                subtitles.push(sub(lang));
            }
            None => subtitles.push(sub(None)),
        }
    }

    // Attach library records already known for these paths.
    let paths: Vec<String> = names.iter().map(|n| dir.join(n).to_string_lossy().to_string()).collect();
    let mut file_ids: HashMap<String, (i64, i64, Option<i64>)> = HashMap::new();
    let mut by_id: HashMap<i64, LibraryVideo> = HashMap::new();
    if !paths.is_empty() {
        let placeholders = vec!["?"; paths.len()].join(",");
        let params: Vec<&dyn ToSql> = paths.iter().map(|p| p as &dyn ToSql).collect();
        let db = state.shared.db();
        let mut stmt = db.prepare(&format!(
            "SELECT path, video_id, size, mtime FROM video_files WHERE path IN ({placeholders})"
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |r| {
            Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?)))
        })?;
        for row in rows {
            let (p, info) = row?;
            file_ids.insert(p, info);
        }
        if !file_ids.is_empty() {
            let ids: Vec<String> = file_ids.values().map(|(id, _, _)| id.to_string()).collect();
            for v in load_videos(&db, &state.shared.thumbs_dir, &format!("v.id IN ({})", ids.join(",")), &[], "")? {
                by_id.insert(v.id, v);
            }
        }
    }

    let videos = video_entries
        .into_iter()
        .zip(paths)
        .enumerate()
        .map(|(i, ((name, size, mtime, created), path))| {
            // Only trust the record if the file hasn't changed since it was hashed.
            let video = file_ids
                .get(&path)
                .filter(|(_, s, m)| *s == size && *m == mtime)
                .and_then(|(id, _, _)| by_id.get(id).cloned());
            VideoFile { name, path, size, mtime, created, subtitles: subs_by_video.remove(&i).unwrap_or_default(), video }
        })
        .collect();

    state.indexer.index_folder(dir.to_path_buf());

    Ok(DirListing {
        parent: dir.parent().map(|p| p.to_string_lossy().to_string()),
        path: dir_str,
        folders,
        videos,
        subtitles,
    })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderPreview {
    pub path: String,
    /// Fingerprint of the preview video, once its thumbnail exists.
    pub thumb: Option<String>,
    /// Videos directly inside, and their total size.
    pub video_count: usize,
    pub total_size: u64,
    pub folder_count: usize,
}

/// How many subfolders to look into for a preview when a folder has no videos of its own.
const PREVIEW_SUBFOLDERS: usize = 5;

struct FolderSummary {
    video_count: usize,
    total_size: u64,
    folder_count: usize,
    /// The video to show on the folder tile: the largest one inside the folder (usually the main
    /// feature, not a sample or extra), else the largest across its first few subfolders
    /// (e.g. a show folder holding seasons). Ties go to the first by name.
    preview: Option<(std::path::PathBuf, i64, Option<i64>)>,
}

fn sorted_entries(dir: &Path) -> (Vec<(String, std::fs::Metadata)>, Vec<String>) {
    let mut videos = Vec::new();
    let mut folders = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        if is_hidden(&meta, &name) {
            continue;
        }
        if meta.is_dir() {
            folders.push(name);
        } else if is_video(&name) {
            videos.push((name, meta));
        }
    }
    videos.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    folders.sort_by(|a, b| natural_cmp(a, b));
    (videos, folders)
}

fn summarize_folder(dir: &Path) -> FolderSummary {
    let (videos, folders) = sorted_entries(dir);
    let as_preview = |dir: &Path, (name, meta): &(String, std::fs::Metadata)| {
        (dir.join(name), meta.len() as i64, file_mtime(meta))
    };
    // Entries are in name order, so keeping the first of equal sizes breaks ties by name.
    let largest = |candidates: Vec<(std::path::PathBuf, i64, Option<i64>)>| {
        candidates.into_iter().reduce(|best, c| if c.1 > best.1 { c } else { best })
    };
    let preview = largest(videos.iter().map(|v| as_preview(dir, v)).collect()).or_else(|| {
        largest(
            folders
                .iter()
                .take(PREVIEW_SUBFOLDERS)
                .flat_map(|f| {
                    let sub = dir.join(f);
                    sorted_entries(&sub).0.iter().map(|v| as_preview(&sub, v)).collect::<Vec<_>>()
                })
                .collect(),
        )
    });
    FolderSummary {
        video_count: videos.len(),
        total_size: videos.iter().map(|(_, m)| m.len()).sum(),
        folder_count: folders.len(),
        preview,
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderSubtitle {
    pub name: String,
    pub path: String,
    /// Named after the video (`Movie.srt`, `Movie.en.srt`), so very likely its own.
    pub matches: bool,
    pub lang: Option<String>,
}

/// Subtitle files beside a video, the ones named after it first, then by name.
fn subtitles_beside(video_path: &Path) -> Vec<FolderSubtitle> {
    let (Some(dir), Some(video_name)) = (video_path.parent(), video_path.file_name()) else { return Vec::new() };
    let video_name = [video_name.to_string_lossy().to_string()];
    let mut subs: Vec<FolderSubtitle> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if !is_subtitle(&name) || !e.file_type().is_ok_and(|t| t.is_file()) {
                return None;
            }
            let paired = pair(&video_name, &name);
            Some(FolderSubtitle {
                path: dir.join(&name).to_string_lossy().to_string(),
                matches: paired.is_some(),
                lang: paired.and_then(|(_, lang)| lang),
                name,
            })
        })
        .collect();
    subs.sort_by(|a, b| b.matches.cmp(&a.matches).then_with(|| natural_cmp(&a.name, &b.name)));
    subs
}

/// Subtitles in the same folder as a video, as suggestions to link to it.
#[tauri::command]
pub async fn folder_subtitles(video_path: String) -> Result<Vec<FolderSubtitle>> {
    let path = normalize_path(&video_path);
    tauri::async_runtime::spawn_blocking(move || subtitles_beside(Path::new(&path)))
        .await
        .map_err(|e| Error::msg(e.to_string()))
}

/// Preview thumbnail, video count and size for folder tiles. Previews that aren't ready
/// are generated in the background and announced with "media-updated".
#[tauri::command]
pub async fn folder_previews(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<FolderPreview>> {
    let shared = state.shared.clone();
    let (previews, missing) = tauri::async_runtime::spawn_blocking(move || {
        let mut previews = Vec::new();
        let mut missing = Vec::new();
        for p in paths {
            let path = normalize_path(&p);
            let summary = summarize_folder(Path::new(&path));
            let mut thumb = None;
            if let Some((file, size, mtime)) = summary.preview {
                let fp: Option<String> = shared
                    .db()
                    .query_row(
                        "SELECT v.fingerprint FROM video_files f JOIN videos v ON v.id = f.video_id
                         WHERE f.path = ?1 AND f.size = ?2 AND f.mtime IS ?3",
                        rusqlite::params![file.to_string_lossy(), size, mtime],
                        |r| r.get(0),
                    )
                    .ok();
                match fp.filter(|fp| crate::library::thumb_path(&shared.thumbs_dir, fp).exists()) {
                    Some(fp) => thumb = Some(fp),
                    None => missing.push(file),
                }
            }
            previews.push(FolderPreview {
                path,
                thumb,
                video_count: summary.video_count,
                total_size: summary.total_size,
                folder_count: summary.folder_count,
            });
        }
        (previews, missing)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?;
    state.indexer.ensure_file_media(missing);
    Ok(previews)
}

/// Folders whose own name contains `text` (case-insensitive), found through the library's
/// video paths: exact names first, then shallower folders, at most `limit`.
pub fn folders_matching(conn: &rusqlite::Connection, text: &str, limit: usize) -> Result<Vec<String>> {
    let needle = text.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = format!("%{}%", needle.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let mut stmt = conn.prepare("SELECT path FROM video_files WHERE lower(path) LIKE ?1 ESCAPE '\\' LIMIT 5000")?;
    let paths: Vec<String> = stmt.query_map([&pattern], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let mut found: Vec<String> = Vec::new();
    for p in &paths {
        // Every ancestor folder (not the drive root, not the file itself) whose name matches.
        let mut dir = Path::new(p).parent();
        while let Some(d) = dir {
            let Some(name) = d.file_name().map(|n| n.to_string_lossy().to_lowercase()) else { break };
            if name.contains(&needle) {
                let s = d.to_string_lossy().to_string();
                if !found.iter().any(|f| f.eq_ignore_ascii_case(&s)) {
                    found.push(s);
                }
            }
            dir = d.parent();
        }
    }
    let name_of = |p: &str| p.rsplit('\\').next().unwrap_or(p).to_lowercase();
    found.sort_by_key(|p| (name_of(p) != needle, p.matches('\\').count(), p.to_lowercase()));
    found.truncate(limit);
    Ok(found)
}

#[tauri::command]
pub async fn search_folders(state: State<'_, AppState>, text: String) -> Result<Vec<String>> {
    folders_matching(&state.shared.db(), &text, 8)
}

/// Subfolders only, for the sidebar tree.
#[tauri::command]
pub async fn list_subfolders(path: String) -> Result<Vec<FolderEntry>> {
    let dir_str = normalize_path(&path);
    let dir = Path::new(&dir_str);
    let mut folders: Vec<FolderEntry> = std::fs::read_dir(dir)?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let meta = e.metadata().ok()?;
            (meta.is_dir() && !is_hidden(&meta, &name)).then(|| FolderEntry::new(dir, name, &meta))
        })
        .collect();
    folders.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    Ok(folders)
}

/// Normalize a Windows path for Explorer: backslashes, uppercase drive letter, and no trailing
/// backslash on non-root paths (Explorer fails or opens Documents on malformed quoting/slashes).
fn clean_explorer_path(path: &str) -> String {
    let p = normalize_path(path);
    if p.len() > 3 {
        p.trim_end_matches('\\').to_string()
    } else {
        p
    }
}

#[cfg(windows)]
fn reveal_in_explorer_win32(path: &str) -> Result<()> {
    use std::ffi::c_void;
    use std::os::windows::process::CommandExt;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pvreserved: *const c_void, dwcoinit: u32) -> i32;
        fn CoUninitialize();
        fn CoTaskMemFree(pv: *const c_void);
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(pszpath: *const u16) -> *mut c_void;
        fn SHOpenFolderAndSelectItems(
            pidlfolder: *const c_void,
            cidl: u32,
            apidl: *const *const c_void,
            dwflags: u32,
        ) -> i32;
    }
    const COINIT_APARTMENTTHREADED: u32 = 0x2;

    // Run on a clean STA thread so COM initialization succeeds and Explorer handles spaces,
    // commas, Unicode, and existing Explorer windows natively instead of CLI arg parsing.
    let owned = path.to_string();
    let shell_ok = std::thread::spawn(move || -> bool {
        let wide: Vec<u16> = owned.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let hr = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED);
            let pidl = ILCreateFromPathW(wide.as_ptr());
            let ok = if !pidl.is_null() {
                let open_hr = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
                CoTaskMemFree(pidl);
                open_hr >= 0
            } else {
                false
            };
            if hr >= 0 {
                CoUninitialize();
            }
            ok
        }
    })
    .join()
    .unwrap_or(false);

    if !shell_ok {
        // Fallback: use `raw_arg` so quotes wrap only the path (`/select,"path"`), never the
        // `/select,` flag itself (which Rust's `.arg()` quotes when the path contains spaces).
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()?;
    }
    Ok(())
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> Result<()> {
    let path = clean_explorer_path(&path);
    if !Path::new(&path).exists() {
        return Err(Error::msg(format!("File or folder not found: {path}")));
    }
    #[cfg(windows)]
    reveal_in_explorer_win32(&path)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub new_path: String,
    pub renamed_subtitles: usize,
    /// Subtitles that couldn't be renamed (the video itself was).
    pub failed: Vec<String>,
}

fn rename_error(name: &str, e: std::io::Error) -> Error {
    // 32 = ERROR_SHARING_VIOLATION: typically the file is open in a player.
    if e.raw_os_error() == Some(32) || e.kind() == std::io::ErrorKind::PermissionDenied {
        Error::msg(format!("Couldn't rename \"{name}\": it's open in another program (close the player and try again)"))
    } else {
        Error::msg(format!("Couldn't rename \"{name}\": {e}"))
    }
}

/// Rename a video or subtitle in place. For videos, paired subtitles can follow along,
/// and the library record moves with the file so tags and history are kept.
#[tauri::command]
pub async fn rename_file(
    state: State<'_, AppState>,
    path: String,
    new_name: String,
    with_subtitles: bool,
) -> Result<RenameResult> {
    let path = normalize_path(&path);
    let file = Path::new(&path);
    let (Some(dir), Some(old_name)) = (file.parent(), file.file_name().map(|n| n.to_string_lossy().to_string())) else {
        return Err(Error::msg("Not a file path"));
    };
    if !file.is_file() {
        return Err(Error::msg(format!("\"{old_name}\" no longer exists")));
    }
    let new_name = new_name.trim().to_string();
    let siblings: Vec<String> = std::fs::read_dir(dir)?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    let renames = crate::rename::plan(&old_name, &new_name, with_subtitles, &siblings)?;

    let mut result = RenameResult { new_path: path.clone(), renamed_subtitles: 0, failed: Vec::new() };
    for (i, (from, to)) in renames.iter().enumerate() {
        let (from_path, to_path) = (dir.join(from), dir.join(to));
        if let Err(e) = std::fs::rename(&from_path, &to_path) {
            if i == 0 {
                return Err(rename_error(from, e));
            }
            result.failed.push(from.clone());
            continue;
        }
        if i == 0 {
            let (old_s, new_s) = (from_path.to_string_lossy().to_string(), to_path.to_string_lossy().to_string());
            let db = state.shared.db();
            db.execute("UPDATE video_files SET path = ?1 WHERE path = ?2", [&new_s, &old_s])?;
            db.execute(
                "UPDATE videos SET last_known_path = ?1, filename = ?2 WHERE last_known_path = ?3",
                [&new_s, to, &old_s],
            )?;
            result.new_path = new_s;
        } else {
            result.renamed_subtitles += 1;
        }
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub deleted: usize,
    pub subtitles_deleted: usize,
    /// Names of files that couldn't be moved to the Recycle Bin (e.g. open in a player).
    pub failed: Vec<String>,
}

/// Move files to the Recycle Bin, optionally with each video's paired subtitles,
/// and drop deleted videos from the library.
#[tauri::command]
pub async fn delete_files(state: State<'_, AppState>, paths: Vec<String>, with_subtitles: bool) -> Result<DeleteResult> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<DeleteResult> {
        let name_of = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let mut result = DeleteResult { deleted: 0, subtitles_deleted: 0, failed: Vec::new() };

        // (path, is an extra subtitle pulled in by its video)
        let mut targets: Vec<(std::path::PathBuf, bool)> = Vec::new();
        let mut siblings_by_dir: HashMap<std::path::PathBuf, Vec<String>> = HashMap::new();
        for p in &paths {
            let path = std::path::PathBuf::from(normalize_path(p));
            if !path.is_file() {
                result.failed.push(name_of(&path));
                continue;
            }
            let name = name_of(&path);
            targets.push((path.clone(), false));
            if with_subtitles && is_video(&name) {
                let Some(dir) = path.parent() else { continue };
                let siblings = siblings_by_dir.entry(dir.to_path_buf()).or_insert_with(|| {
                    std::fs::read_dir(dir)
                        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
                        .unwrap_or_default()
                });
                for sub in crate::rename::paired_subtitles(&name, siblings) {
                    let sub_path = dir.join(sub);
                    if !targets.iter().any(|(t, _)| t == &sub_path) {
                        targets.push((sub_path, true));
                    }
                }
            }
        }

        for (path, extra_sub) in targets {
            if trash::delete(&path).is_err() {
                result.failed.push(name_of(&path));
                continue;
            }
            if extra_sub {
                result.subtitles_deleted += 1;
            } else {
                result.deleted += 1;
            }
            if is_video(&name_of(&path)) {
                crate::library::forget_path(&shared.db(), &shared.thumbs_dir, &path.to_string_lossy())?;
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FolderContents {
    pub files: usize,
    pub videos: usize,
    pub folders: usize,
    pub total_size: u64,
}

fn tally_folder(dir: &Path, into: &mut FolderContents) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(t) = entry.file_type() else { continue };
        if t.is_dir() {
            into.folders += 1;
            tally_folder(&entry.path(), into);
        } else if t.is_file() {
            into.files += 1;
            into.total_size += entry.metadata().map(|m| m.len()).unwrap_or(0);
            if is_video(&entry.file_name().to_string_lossy()) {
                into.videos += 1;
            }
        }
    }
}

/// Everything inside these folders (recursively), for the delete confirmation.
#[tauri::command]
pub async fn folder_contents(paths: Vec<String>) -> Result<FolderContents> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut total = FolderContents::default();
        for p in paths {
            tally_folder(Path::new(&normalize_path(&p)), &mut total);
        }
        total
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))
}

/// A drive root like `D:\`; never deleted.
fn is_drive_root(path: &str) -> bool {
    let p = path.trim_end_matches('\\');
    p.len() <= 2
}

/// Move folders (with everything inside) to the Recycle Bin and forget their contents:
/// library records, favorites and watchlist entries.
#[tauri::command]
pub async fn delete_folders(state: State<'_, AppState>, paths: Vec<String>) -> Result<DeleteResult> {
    let shared = state.shared.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<DeleteResult> {
        let mut result = DeleteResult { deleted: 0, subtitles_deleted: 0, failed: Vec::new() };
        for p in paths {
            let path = normalize_path(&p);
            let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(path.clone());
            if is_drive_root(&path) || !Path::new(&path).is_dir() || trash::delete(&path).is_err() {
                result.failed.push(name);
                continue;
            }
            result.deleted += 1;
            crate::library::forget_folder(&shared.db(), &shared.thumbs_dir, &path)?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
}

/// Open a folder itself in Explorer (as opposed to selecting it in its parent).
#[tauri::command]
pub async fn open_in_explorer(path: String) -> Result<()> {
    let path = clean_explorer_path(&path);
    if !Path::new(&path).is_dir() {
        return Err(Error::msg(format!("Folder not found: {path}")));
    }
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(&path).spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::natural_cmp;
    use std::cmp::Ordering::*;

    #[test]
    fn folder_summary_picks_a_preview_video() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        let write = |rel: &str, bytes: usize| {
            let p = r.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, vec![0u8; bytes]).unwrap();
        };
        write("Movies/a sample.mkv", 20);
        write("Movies/b 10.mkv", 300);
        write("Movies/b 2.mkv", 200);
        write("Movies/notes.txt", 5000);
        write("Movies/Extras/x.mp4", 9000);
        write("Show/Season 2/e1.mkv", 50);
        write("Show/Season 1/e1.mkv", 30);
        write("Ties/b.mkv", 100);
        write("Ties/a.mkv", 100);
        std::fs::create_dir_all(r.join("Empty")).unwrap();

        let movies = super::summarize_folder(&r.join("Movies"));
        assert_eq!((movies.video_count, movies.total_size, movies.folder_count), (3, 520, 1));
        assert_eq!(
            movies.preview.unwrap().0,
            r.join("Movies").join("b 10.mkv"),
            "largest video in the folder; non-videos and subfolders don't count"
        );

        let show = super::summarize_folder(&r.join("Show"));
        assert_eq!((show.video_count, show.folder_count), (0, 2));
        assert_eq!(
            show.preview.unwrap().0,
            r.join("Show").join("Season 2").join("e1.mkv"),
            "falls back to the largest across subfolders"
        );

        assert_eq!(super::summarize_folder(&r.join("Ties")).preview.unwrap().0, r.join("Ties").join("a.mkv"), "ties go to the first by name");

        assert!(super::summarize_folder(&r.join("Empty")).preview.is_none());
    }

    #[test]
    fn suggests_subtitles_beside_a_video() {
        let dir = tempfile::tempdir().unwrap();
        for n in ["Movie.mkv", "zz.srt", "Movie.en.srt", "Other.srt", "Movie.srt", "notes.txt"] {
            std::fs::write(dir.path().join(n), b"x").unwrap();
        }
        std::fs::create_dir(dir.path().join("Subs.srt")).unwrap(); // a folder, not a file
        let subs = super::subtitles_beside(&dir.path().join("Movie.mkv"));
        let got: Vec<(&str, bool, Option<&str>)> = subs.iter().map(|s| (s.name.as_str(), s.matches, s.lang.as_deref())).collect();
        assert_eq!(
            got,
            vec![("Movie.en.srt", true, Some("en")), ("Movie.srt", true, None), ("Other.srt", false, None), ("zz.srt", false, None)],
            "the video's own subtitles first, then the rest by name"
        );
    }

    #[test]
    fn finds_folders_by_name_through_video_paths() {
        let conn = crate::db::open_in_memory().unwrap();
        for (i, p) in [
            "F:\\Shows\\Season 1\\e1.mkv",
            "F:\\Shows\\Season 2\\e1.mkv",
            "F:\\Old Shows\\x.mkv",
            "G:\\Movies\\showstopper.mkv",
            "G:\\Movies\\Long Shows Archive\\y.mkv",
        ]
        .iter()
        .enumerate()
        {
            crate::library::upsert_video(&conn, &format!("fp{i}"), 1, None, p, "v.mkv").unwrap();
        }
        let found = super::folders_matching(&conn, "shows", 8).unwrap();
        assert_eq!(
            found,
            vec!["F:\\Shows", "F:\\Old Shows", "G:\\Movies\\Long Shows Archive"],
            "exact name first, then shallower; file names and the drive root don't count"
        );
        assert_eq!(super::folders_matching(&conn, "season", 1).unwrap(), vec!["F:\\Shows\\Season 1"]);
        assert!(super::folders_matching(&conn, "  ", 8).unwrap().is_empty());
        assert!(super::folders_matching(&conn, "100%", 8).unwrap().is_empty(), "wildcards are literal");
    }

    #[test]
    fn drive_roots_are_protected() {
        assert!(super::is_drive_root("D:\\"));
        assert!(super::is_drive_root("D:"));
        assert!(!super::is_drive_root("D:\\Movies"));
    }

    #[test]
    fn tallies_folder_contents_recursively() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        std::fs::create_dir_all(r.join("S1/Extras")).unwrap();
        std::fs::write(r.join("a.mkv"), vec![0u8; 100]).unwrap();
        std::fs::write(r.join("notes.txt"), vec![0u8; 10]).unwrap();
        std::fs::write(r.join("S1/e1.mp4"), vec![0u8; 50]).unwrap();
        std::fs::write(r.join("S1/Extras/x.avi"), vec![0u8; 5]).unwrap();
        let mut t = super::FolderContents::default();
        super::tally_folder(r, &mut t);
        assert_eq!((t.files, t.videos, t.folders, t.total_size), (4, 3, 2, 165));
    }

    #[test]
    fn natural_ordering() {
        assert_eq!(natural_cmp("Episode 2", "Episode 10"), Less);
        assert_eq!(natural_cmp("ep02", "ep2"), Equal);
        assert_eq!(natural_cmp("b", "A"), Greater);
    }

    #[test]
    fn cleans_explorer_paths() {
        assert_eq!(super::clean_explorer_path("f:/New folder/clip.mp4"), "F:\\New folder\\clip.mp4");
        assert_eq!(super::clean_explorer_path("f:\\New folder\\"), "F:\\New folder");
        assert_eq!(super::clean_explorer_path("f:\\"), "F:\\");
        assert_eq!(super::clean_explorer_path("f:"), "F:\\");
    }
}
